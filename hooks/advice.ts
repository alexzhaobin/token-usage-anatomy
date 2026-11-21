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
// What it cannot know is how much the new chat will have to read again
// (files, mostly). So it hints only when the saving is clear: a payback
// within two prompts and a context at least 30k tokens smaller.

import { tokensShort } from './format'
import { priceFor, ratesFor } from './pricing'
import type { Rates } from './prices'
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
}

export type Advice = {
  contextTokens: number
  /** Where a new chat starts: what is preloaded plus the handoff. */
  freshTokens: number
  isCold: boolean
  hasHandoff: boolean
  /** Prompts until a new chat has cost less than carrying on; 1 is within the next prompt. */
  paybackPrompts: number
  /** What the next prompt's context costs here and in a new chat, handoff included (API list prices). */
  hereUsd: number
  newUsd: number
  /** Clear enough to say so. */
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
  const fresh = input.preloadedTokens + input.handoffTokens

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
  // Every later request reads its context from the cache.
  const savedPerRequest = context * here.cacheRead - fresh * there.cacheRead

  if (savedPerRequest <= 0) {
    return undefined
  }

  const requestsToPayBack = (firstThere - firstHere) / savedPerRequest + 1
  const paybackPrompts = Math.max(1, Math.ceil(requestsToPayBack / requests))

  return {
    contextTokens: context,
    freshTokens: fresh,
    isCold: input.isCold,
    hasHandoff: input.hasHandoff,
    paybackPrompts,
    hereUsd: (firstHere + (requests - 1) * context * here.cacheRead) * PER_TOKEN,
    newUsd: (firstThere + (requests - 1) * fresh * there.cacheRead) * PER_TOKEN,
    isSuggested: paybackPrompts <= SUGGEST_WITHIN && context - fresh >= MIN_SAVED_TOKENS,
  }
}

/** The mean number of requests the last prompts took; 1 when none says. */
export function requestsPerPrompt(rows: readonly CostRow[]): number {
  const counts = rows
    .slice(-10)
    .map(row => row.requests)
    .filter((count): count is number => count !== undefined && count > 0)

  return counts.length === 0 ? 1 : counts.reduce((sum, count) => sum + count, 0) / counts.length
}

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

  return advise({
    contextTokens: context.tokens,
    preloadedTokens: preloaded.tokens,
    handoffTokens: hasHandoff && facts.handoff !== null ? facts.handoff.tokens : HANDOFF_TOKENS,
    hasHandoff,
    requestsPerPrompt: requestsPerPrompt(facts.rows),
    isCold: facts.assumeCold === true || (cache.expiresAt !== null && facts.now >= cache.expiresAt),
    ttlMs: cache.ttlMs,
    model: cache.model,
  })
}

/**
 * Whether a handoff written now, while the cache is still warm, would
 * clearly be the cheaper way back once it has lapsed: judged as it will be
 * then, cold and with the handoff saved.
 */
export function isHandoffWorthIt(facts: SessionFacts): boolean {
  const saved: Handoff = { promptNo: facts.promptNo, path: '', tokens: HANDOFF_TOKENS, at: facts.now, isAuto: true }

  return adviceFor({ ...facts, assumeCold: true, handoff: saved })?.isSuggested === true
}

const prompts = (count: number): string => `${count} ${count === 1 ? 'prompt' : 'prompts'}`

/**
 * The hint in words, shortened where the full sentence and its button
 * (`reserved` cells) would take more than two rows.
 */
export function adviceLine(advice: Advice, columns: number, reserved = 0): string {
  const context = tokensShort(advice.contextTokens)
  const fresh = tokensShort(advice.freshTokens)
  const payback = `pays back within ${prompts(advice.paybackPrompts)}`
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
        `A new chat is likely cheaper: every request here re-reads ${context}, a new chat starts at about ${fresh} and ${payback}.` +
          (advice.hasHandoff ? ' Handoff ready.' : ''),
        `A new chat is likely cheaper: ${context} re-read per request here, about ${fresh} there.`,
      ]

  return lines.find(line => line.length + reserved <= columns * 2) ?? lines.at(-1) ?? ''
}
