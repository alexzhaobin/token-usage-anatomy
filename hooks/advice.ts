// Carry on here, or start a new chat? The arithmetic behind the band's hint.
//
// Every model request re-sends the whole conversation, so a long one is
// paid for again with each request: read from the cache while it is warm,
// written to it again once it has lapsed. A new chat starts from what is
// loaded before the first prompt plus a handoff prompt that carries the
// context over. Starting one costs something (writing the handoff, and the
// new chat's first cache write) and then saves the difference in context
// on every request. Pure: no `$`.
//
// Where the person's own sessions say enough (profile.ts), the sums use
// them: what a new chat reads back in its first prompt, the requests a
// prompt takes, the chance the cache lapses before the next prompt and how
// many prompts a session like this one has left. Even so, it hints only
// when the saving is clear: a payback within two prompts and a context at
// least 30k tokens smaller.
//
// Cost is not all of it: in a long context the model loses track of what
// sits in the middle. That has no price to work out, so from the size where
// the person's answers start to slip (150k until their history shows it),
// and a prompt before it at their usual growth, the hint speaks up whatever
// the cost says.

import { tokensShort } from './format'
import { priceFor, ratesFor } from './pricing'
import type { Rates } from './prices'
import { growths, lapseChance, median, promptsLeft } from './profile'
import type { Profile, Slip } from './profile'
import { FIVE_MINUTES } from './state'
import type { CacheClock, CostRow, Handoff, Preloaded } from '../types'

/** A handoff prompt's size before one is written: the request asks for 600 words at most. */
export const HANDOFF_TOKENS = 1_000
/** What writing one takes in output, some thinking included. */
export const HANDOFF_OUTPUT_TOKENS = 2_000
/** A new chat is hinted at when it pays back within this many prompts. */
export const SUGGEST_WITHIN = 2
/** ...and starts at least this many tokens smaller. */
export const MIN_SAVED_TOKENS = 30_000
/** Past this, the hint speaks up for the answers' sake, whatever the cost, until the person's history shows where. */
export const LONG_CONTEXT_TOKENS = 150_000
/** Prompts of this session needed before its own requests or growth are used over the history's. */
export const OWN_PROMPTS = 3
/** Requests per prompt before this session or its history says: low, to stay cautious. */
export const REQUESTS_PER_PROMPT = 4

const PER_TOKEN = 1 / 1_000_000

export type AdviceInput = {
  /** What the next request here re-sends. */
  contextTokens: number
  /** What a new chat holds before its first prompt. */
  preloadedTokens: number
  /** The handoff prompt's size: the saved one's, else HANDOFF_TOKENS. */
  handoffTokens: number
  /** A handoff written since the last prompt is saved: starting over costs no request here. */
  hasHandoff: boolean
  /** The model requests a prompt takes in this session, on average. */
  requestsPerPrompt: number
  /** The cache has lapsed: the next request here writes the context again. */
  isCold: boolean
  ttlMs: number
  model: string
  /** What a new chat reads back in its first prompt, learned; 0 when not known. */
  rebuildTokens?: number
  /** The chance the cache lapses before each later prompt, learned; 0 when not known. */
  lapseChance?: number
  /** The prompts a session like this one has left, learned; no limit when not known. */
  promptsLeft?: number
  /** Where the answers slip, learned; LONG_CONTEXT_TOKENS when not known. */
  slip?: Slip
  /** The context's usual growth per prompt; none when not known. */
  growthPerPrompt?: number
}

export type Advice = {
  contextTokens: number
  /** Where a new chat starts: what is preloaded, the handoff and what it reads back in its first prompt. */
  freshTokens: number
  isCold: boolean
  hasHandoff: boolean
  /** Prompts until a new chat has cost less than carrying on; 1 is within the next prompt. */
  paybackPrompts: number
  /** What the next prompt's context costs here and in a new chat, handoff included (API list prices). */
  hereUsd: number
  newUsd: number
  /** Clearly cheaper: a payback within SUGGEST_WITHIN prompts and MIN_SAVED_TOKENS smaller. */
  isCheaper: boolean
  /** Past where the answers slip, and MIN_SAVED_TOKENS smaller. */
  isLong: boolean
  /** Not there yet, but one prompt's usual growth away. */
  isNearing: boolean
  /** Where the answers slip, if anywhere. */
  slipTokens?: number
  /** That figure comes from the person's own sessions. */
  isSlipLearned: boolean
  /** Clear enough to say so: cheaper, long or nearing it. */
  isSuggested: boolean
}

const asPrompt = (tokens: number) => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: tokens, cacheCreationTokens: 0 })

/**
 * Compares carrying on with starting a new chat, by what the context alone
 * costs (the work itself costs the same either way). Undefined when a new
 * chat would start no smaller.
 */
export function advise(input: AdviceInput): Advice | undefined {
  const context = input.contextTokens
  const fresh = input.preloadedTokens + input.handoffTokens + (input.rebuildTokens ?? 0)

  if (context <= fresh) {
    return undefined
  }

  const entry = priceFor(input.model).entry
  const here = ratesFor(entry, asPrompt(context))
  const there = ratesFor(entry, asPrompt(fresh))
  const write = (rates: Rates): number => (input.ttlMs > FIVE_MINUTES ? rates.write1h : rates.write5m)
  const requests = Math.max(1, input.requestsPerPrompt)

  // The first request each way: here it reads the cache or writes it again;
  // there the handoff is written first (a request over this context), then
  // the new chat writes its own, smaller cache.
  const firstHere = context * (input.isCold ? write(here) : here.cacheRead)
  const handoff = input.hasHandoff ? 0 : firstHere + HANDOFF_OUTPUT_TOKENS * here.output
  const firstThere = handoff + fresh * write(there)
  // Every later request reads its context from the cache, but the first of
  // each later prompt writes it again when the person was away too long.
  const savedRead = context * here.cacheRead - fresh * there.cacheRead

  if (savedRead <= 0) {
    return undefined
  }

  const lapse = input.lapseChance ?? 0
  const savedWrite = context * write(here) - fresh * write(there)
  const savedPrompt = (requests - 1) * savedRead + lapse * savedWrite + (1 - lapse) * savedRead
  const afterFirst = firstHere - firstThere + (requests - 1) * savedRead
  const paybackPrompts = afterFirst >= 0 ? 1 : 1 + Math.ceil(-afterFirst / savedPrompt)
  const isSmaller = context - fresh >= MIN_SAVED_TOKENS
  const isCheaper =
    paybackPrompts <= SUGGEST_WITHIN && isSmaller && (input.promptsLeft === undefined || paybackPrompts <= input.promptsLeft)
  const slipTokens = input.slip === undefined ? LONG_CONTEXT_TOKENS : input.slip === 'none' ? undefined : input.slip.tokens
  const isLong = slipTokens !== undefined && context >= slipTokens && isSmaller
  const growth = input.growthPerPrompt ?? 0
  const isNearing = !isLong && slipTokens !== undefined && growth > 0 && context + growth >= slipTokens && isSmaller

  return {
    contextTokens: context,
    freshTokens: fresh,
    isCold: input.isCold,
    hasHandoff: input.hasHandoff,
    paybackPrompts,
    hereUsd: (firstHere + (requests - 1) * context * here.cacheRead) * PER_TOKEN,
    newUsd: (firstThere + (requests - 1) * fresh * there.cacheRead) * PER_TOKEN,
    isCheaper,
    isLong,
    isNearing,
    ...(slipTokens === undefined ? {} : { slipTokens }),
    isSlipLearned: input.slip !== undefined,
    isSuggested: isCheaper || isLong || isNearing,
  }
}

/** The mean number of requests the last prompts took; REQUESTS_PER_PROMPT when none says. */
export function requestsPerPrompt(rows: readonly CostRow[]): number {
  const counts = rows
    .slice(-10)
    .map(row => row.requests)
    .filter((count): count is number => count !== undefined && count > 0)

  return counts.length === 0 ? REQUESTS_PER_PROMPT : counts.reduce((sum, count) => sum + count, 0) / counts.length
}

/** This session's growth from prompt to prompt, compactions left out. */
const growthsOf = (rows: readonly CostRow[]): number[] => growths(rows.map(row => row.context?.tokens))

/** A handoff is fresh while no prompt has been answered since it was written. */
export const isFresh = (handoff: Handoff | null, promptNo: number): handoff is Handoff =>
  handoff !== null && handoff.promptNo === promptNo

export type SessionFacts = {
  rows: readonly CostRow[]
  preloaded: Preloaded | null
  cache: CacheClock
  handoff: Handoff | null
  promptNo: number
  now: number
  /** Judge as if the cache had lapsed: what is true once the countdown ends. */
  assumeCold?: boolean
  /** What the person's past sessions teach, once read. */
  profile?: Profile
  /** Keep-warm renewals after each prompt: the cache lives that many lifetimes more. */
  keepWarm?: number
}

/** This session's own figure once it has OWN_PROMPTS of them, else the history's. */
function ownOr<T>(own: readonly unknown[], mine: T, learned: T | undefined): T {
  return own.length >= OWN_PROMPTS || learned === undefined ? mine : learned
}

/**
 * The advice for the session as it stands, or undefined while something it
 * rests on is not known: the context's size, what is preloaded, the model
 * or the cache's lifetime. Nothing here is guessed.
 */
export function adviceFor(facts: SessionFacts): Advice | undefined {
  const context = [...facts.rows].reverse().find(row => row.context !== undefined)?.context
  const { cache, preloaded } = facts

  if (context === undefined || preloaded === null || cache.model === undefined || cache.isTtlKnown !== true) {
    return undefined
  }

  const hasHandoff = isFresh(facts.handoff, facts.promptNo)
  const { profile } = facts
  const counted = facts.rows.slice(-10).filter(row => row.requests !== undefined && row.requests > 0)
  const steps = growthsOf(facts.rows)
  const lapse = lapseChance(profile, cache.ttlMs * (1 + (facts.keepWarm ?? 0)))
  const left = promptsLeft(profile, facts.promptNo)
  const growth = ownOr(steps, median(steps), profile?.growthPerPrompt)

  return advise({
    contextTokens: context.tokens,
    preloadedTokens: preloaded.tokens,
    handoffTokens: hasHandoff && facts.handoff !== null ? facts.handoff.tokens : HANDOFF_TOKENS,
    hasHandoff,
    requestsPerPrompt: ownOr(counted, requestsPerPrompt(facts.rows), profile?.requestsPerPrompt),
    isCold: facts.assumeCold === true || (cache.expiresAt !== null && facts.now >= cache.expiresAt),
    ttlMs: cache.ttlMs,
    model: cache.model,
    ...(profile?.rebuildTokens === undefined ? {} : { rebuildTokens: profile.rebuildTokens }),
    ...(lapse === undefined ? {} : { lapseChance: lapse }),
    ...(left === undefined ? {} : { promptsLeft: left }),
    ...(profile?.slip === undefined ? {} : { slip: profile.slip }),
    ...(growth === undefined ? {} : { growthPerPrompt: growth }),
  })
}

/**
 * Whether a handoff written now, while the cache is still warm, would
 * clearly be the cheaper way back once it has lapsed: judged as it will be
 * then, cold and with the handoff saved. By cost alone: this spends a
 * request unasked, so a long context is no reason by itself.
 */
export function isHandoffWorthIt(facts: SessionFacts): boolean {
  const saved: Handoff = { promptNo: facts.promptNo, path: '', tokens: HANDOFF_TOKENS, at: facts.now, isAuto: true }

  return adviceFor({ ...facts, assumeCold: true, handoff: saved })?.isCheaper === true
}

const prompts = (count: number): string => `${count} ${count === 1 ? 'prompt' : 'prompts'}`

/**
 * Why a new chat would answer better, in full and short: past where the
 * answers slip, or a prompt from it. From the person's own sessions where
 * they show it, else the general rule.
 */
function slipWords(advice: Advice): [string, string] {
  const context = tokensShort(advice.contextTokens)
  const slip = tokensShort(advice.slipTokens ?? LONG_CONTEXT_TOKENS)

  if (advice.isNearing) {
    return advice.isSlipLearned
      ? [`Context ${context}, about a prompt from ${slip}, where your answers start to slip.`, `About a prompt from ${slip}, where your answers slip.`]
      : [`Context ${context}, about a prompt from ${slip}, where answers may lose track of earlier details.`, `About a prompt from ${slip}, where answers may lose track.`]
  }

  return advice.isSlipLearned
    ? [`Long context (${context}): in your sessions, answers start to slip past about ${slip}.`, `Long context (${context}): your answers slip past about ${slip}.`]
    : [`Long context (${context}): answers may lose track of earlier details.`, `Long context (${context}): answers may lose track.`]
}

/**
 * The hint in words, shortened where the full sentence and its button
 * (`reserved` cells) would take more than two rows.
 */
export function adviceLine(advice: Advice, columns: number, reserved = 0): string {
  const context = tokensShort(advice.contextTokens)
  const fresh = tokensShort(advice.freshTokens)
  const payback = `pays back within ${prompts(advice.paybackPrompts)}`
  const ready = advice.hasHandoff ? ' Handoff ready.' : ''

  if (!advice.isCheaper) {
    const [full, short] = slipWords(advice)
    const lines = [`${full} A new chat from a handoff starts at about ${fresh}.${ready}`, `${short} A new chat starts at about ${fresh}.`]

    return lines.find(line => line.length + reserved <= columns * 2) ?? lines.at(-1) ?? ''
  }

  const lines = advice.isCold
    ? advice.hasHandoff
      ? [
          `Cache cold: your next prompt here writes ${context} again. A new chat from the saved handoff starts at about ${fresh}.`,
          `Cache cold: ${context} to write again here, about ${fresh} in a new chat.`,
        ]
      : [
          `Cache cold: your next prompt here writes ${context} again. A new chat starts at about ${fresh} and ${payback}, writing the handoff included.`,
          `Cache cold: ${context} to write again here, about ${fresh} in a new chat.`,
        ]
    : [
        ...(advice.isLong
          ? [
              `A new chat is likely cheaper, and long contexts lose track of earlier details: every request here re-reads ${context}, a new chat starts at about ${fresh} and ${payback}.${ready}`,
            ]
          : []),
        `A new chat is likely cheaper: every request here re-reads ${context}, a new chat starts at about ${fresh} and ${payback}.${ready}`,
        `A new chat is likely cheaper: ${context} re-read per request here, about ${fresh} there.`,
      ]

  return lines.find(line => line.length + reserved <= columns * 2) ?? lines.at(-1) ?? ''
}

/** The hint as a notice, where no band can show it. */
export function adviceNotice(advice: Advice): string {
  const context = tokensShort(advice.contextTokens)
  const fresh = tokensShort(advice.freshTokens)
  const why = advice.isCheaper
    ? `A new chat is likely cheaper from here: every request re-reads ${context}, a new chat starts at about ${fresh}.`
    : `${slipWords(advice)[0]} A new chat starts at about ${fresh}.`

  return `${why} /token-anatomy handoff writes its first prompt.`
}
