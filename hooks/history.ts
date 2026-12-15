// A session's past, for a chat the mod did not record from its first
// prompt: one resumed in a new process, or one from before the mod was
// installed. Pure: the recorder reads the files.
//
// Two sources, and the mod's own log always wins:
//
//   the log         the rows the mod wrote while it was recording. A resumed
//                   chat's bars are drawn from them again.
//   the transcript  Claude Code's own record of every request. A prompt the
//                   log lacks is rebuilt from it, as a prompt row marked
//                   `source: "transcript"`.
//
// A rebuilt row holds what the transcript holds: each request's tokens,
// model, cache write split, speed and time, priced like any other request.
// It lacks what only the hooks see: tool result sizes, the characters
// streamed, the check against Claude Code's own cost count and the context
// window's size. Those fields are left out, not guessed.
//
// One kind of prompt the log lacks is not rebuilt: a turn the mod was
// running for and did not write (a message from another session that got a
// one-line answer, a row lost to a reload). Its cost is in the log already:
// the next row's check against Claude Code's own cost count shows it as
// unattributed, and a rebuilt row would count those dollars twice.

import { costParts } from './pricing'
import { buildPromptRow, labelOf } from './rows'
import type { Row } from './rows'
import { MIN_CACHE_LOST, cacheLostOf, cachedAfter, tokenTotal } from './steps'
import type { PricedStep } from './steps'
import { summarise } from './subagents'
import type { PricedAgent, SubagentSummary } from './subagents'
import type { TranscriptEntry } from './transcript'
import type { CostParts, CostRow, TokenParts } from '../types'

/** What marks a prompt row rebuilt from the transcript. */
export const REBUILT = 'transcript'

/** One request of a past prompt, as the transcript's digest gives it. */
export type PastRequest = {
  id: string
  /** When its last line was written. */
  at?: number
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  /** Output tokens spent thinking, where the API reported them. */
  thinkingTokens?: number
  cacheWrite5mTokens?: number
  isFast: boolean
  isUsOnly: boolean
  toolUses: number
  /** What the request before it had cached and this one did not read. */
  cacheLost: number
}

/** One turn of a past conversation that a response followed. */
export type PastPrompt = {
  /** When the turn started, and when its last response was written. */
  startedAt?: number
  endedAt?: number
  /** `human` for a prompt the person typed, else who started the turn. */
  origin: string
  /** The text of a typed prompt; empty for any other turn. */
  text: string
  /** Time since the response before it. */
  idleMs?: number
  requests: PastRequest[]
}

/** A subagent's requests, read from its own transcript. */
export type PastAgent = {
  id: string
  type?: string
  description?: string
  entries: readonly TranscriptEntry[]
}

const timeOf = (text: string | undefined): number | undefined => {
  const ms = text === undefined || text === '-' ? NaN : Date.parse(text)

  return Number.isFinite(ms) ? ms : undefined
}

const count = (text: string | undefined): number => (text !== undefined && /^\d+$/.test(text) ? Number(text) : 0)
const reported = (text: string | undefined): number | undefined => (text !== undefined && /^\d+$/.test(text) ? Number(text) : undefined)

function unescape(text: string): string {
  try {
    return JSON.parse(`"${text}"`) as string
  } catch {
    return text.replace(/\\n/g, '\n').replace(/\\"/g, '"')
  }
}

/**
 * The prompts a transcript's digest holds (see digest.ts), oldest first. A
 * turn counts once a response follows it, as the mod numbers prompts, and a
 * response's lines count as one request. With `before`, a turn that started
 * at or after that time, or was still being answered then, is left out: it
 * belongs to the session that is running, which records it itself.
 */
export function pastPrompts(digest: string, before?: number): PastPrompt[] {
  const prompts: PastPrompt[] = []
  const requests = new Map<string, PastRequest>()
  let pending: { at?: number; origin: string; text: string } | undefined
  let current: PastPrompt | undefined
  let lastResponseAt: number | undefined
  let cached: number | undefined

  for (const line of digest.split(/\r?\n/)) {
    const fields = line.split('\t')

    if (fields[0] === 'P') {
      const origin = fields[2] ?? '-'
      pending = { at: timeOf(fields[1]), origin, text: origin === 'human' ? unescape(fields.slice(3).join('\t')) : '' }
      continue
    }

    if (fields[0] !== 'A') {
      continue
    }

    const id = fields[2] ?? ''
    const at = timeOf(fields[1])

    if (id === '' || id === '-') {
      continue
    }

    const known = requests.get(id)

    // Another content block of a response already counted.
    if (known !== undefined) {
      known.toolUses += fields[13] === '1' ? 1 : 0
      known.at = at ?? known.at
      lastResponseAt = at ?? lastResponseAt
      continue
    }

    if (pending !== undefined) {
      current = { startedAt: pending.at, origin: pending.origin, text: pending.text, requests: [] }

      if (pending.at !== undefined && lastResponseAt !== undefined) {
        current.idleMs = Math.max(0, pending.at - lastResponseAt)
      }

      prompts.push(current)
      pending = undefined
    }

    lastResponseAt = at ?? lastResponseAt

    // A response no turn started: nothing to count it under.
    if (current === undefined) {
      continue
    }

    const tokens = {
      inputTokens: count(fields[3]),
      cacheCreationTokens: count(fields[4]),
      cacheReadTokens: count(fields[5]),
      outputTokens: count(fields[6]),
    }
    const request: PastRequest = {
      id,
      at,
      model: fields[12] === undefined || fields[12] === '-' ? '' : fields[12],
      ...tokens,
      thinkingTokens: reported(fields[7]),
      cacheWrite5mTokens: reported(fields[8]),
      isFast: fields[10] === 'fast',
      isUsOnly: fields[11] === 'us',
      toolUses: fields[13] === '1' ? 1 : 0,
      cacheLost: cacheLostOf(cached, tokens),
    }
    cached = cachedAfter(tokens)
    requests.set(id, request)
    current.requests.push(request)
  }

  for (const prompt of prompts) {
    prompt.endedAt = prompt.requests.reduce<number | undefined>((latest, request) => (request.at === undefined ? latest : Math.max(latest ?? 0, request.at)), undefined)
  }

  if (before === undefined) {
    return prompts
  }

  return prompts.filter(prompt => (prompt.startedAt ?? 0) < before && (prompt.endedAt ?? 0) < before)
}

/** The key a request is told by: its four token counts, as in the transcript reader. */
const keyOf = (input: unknown, creation: unknown, read: unknown, output: unknown): string | undefined =>
  [input, creation, read, output].every(value => typeof value === 'number') && [input, creation, read, output].some(value => value !== 0)
    ? `${String(input)}/${String(creation)}/${String(read)}/${String(output)}`
    : undefined

/** The requests a prompt row lists, as keys. None for a row from before the mod listed them. */
export function requestKeys(row: Row): string[] {
  const detail = Array.isArray(row.requestDetail) ? row.requestDetail : []

  return detail.flatMap(values => {
    const key = Array.isArray(values) ? keyOf(values[0], values[1], values[2], values[3]) : undefined

    return key === undefined ? [] : [key]
  })
}

const promptKeys = (prompt: PastPrompt): string[] =>
  prompt.requests.flatMap(request => {
    const key = keyOf(request.inputTokens, request.cacheCreationTokens, request.cacheReadTokens, request.outputTokens)

    return key === undefined ? [] : [key]
  })

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
const isPrompt = (row: Row): boolean => row.kind === 'prompt'
const isRebuilt = (row: Row): boolean => row.source === REBUILT
const atOf = (row: Row): number => {
  const ms = typeof row.at === 'string' ? Date.parse(row.at) : NaN

  return Number.isFinite(ms) ? ms : 0
}

/**
 * A session's rows without the rebuilt prompts that a recorded prompt (or
 * an earlier rebuilt one) already covers: they share a request. It should
 * not happen; it keeps a prompt from being counted twice if it does, say
 * when two sessions read the same transcript at once.
 */
export function dropSuperseded<R extends Row>(rows: readonly R[]): R[] {
  const seen = new Set(rows.filter(row => isPrompt(row) && !isRebuilt(row)).flatMap(requestKeys))

  return rows.filter(row => {
    if (!isPrompt(row) || !isRebuilt(row)) {
      return true
    }

    const keys = requestKeys(row)

    if (keys.some(key => seen.has(key))) {
      return false
    }

    for (const key of keys) {
      seen.add(key)
    }

    return true
  })
}

/** A session's prompt rows in the order they were sent, each counted once. */
export function promptsInOrder<R extends Row>(rows: readonly R[]): R[] {
  return dropSuperseded(rows)
    .filter(isPrompt)
    .map((row, i) => ({ row, i }))
    .sort((a, b) => atOf(a.row) - atOf(b.row) || a.i - b.i)
    .map(item => item.row)
}

/** The row the mod writes each time it starts over a session in a new process. */
export const START = 'start'

/**
 * When each run of the mod over a session began: where a `start` row says
 * so, and for logs from before that row, at a snapshot taken before the
 * first prompt, else at the turn of a recorded prompt whose number does not
 * follow the one before it (an earlier version numbered from 1 again in
 * each process).
 */
export function runStarts(rows: readonly Row[]): number[] {
  const starts: number[] = []
  let previous: number | undefined
  // A start is already noted since the last recorded prompt.
  let isNoted = false

  for (const row of rows) {
    if (row.kind === START || (row.kind === 'context' && row.promptNo === 0)) {
      starts.push(atOf(row))
      isNoted = true
    } else if (isPrompt(row) && !isRebuilt(row)) {
      const no = num(row.promptNo)

      if (!isNoted && (previous === undefined || no <= previous)) {
        // The turn's start: what came before it came before the run.
        starts.push(atOf(row) - num(row.durationMs))
      }

      previous = no
      isNoted = false
    }
  }

  return starts.sort((a, b) => a - b)
}

/**
 * The past prompts the log does not hold and does not account for. A
 * prompt is in the log when a row lists one of its requests; for a row from
 * before requests were listed, when the row was written while the prompt
 * was the latest. It is accounted for when the mod was running and wrote a
 * later prompt in the same run: that row's check against Claude Code's own
 * cost count already shows the prompt's cost, as unattributed.
 */
export function unrecorded(prompts: readonly PastPrompt[], logged: readonly Row[]): PastPrompt[] {
  const rows = logged.filter(isPrompt)
  const keys = new Set(rows.flatMap(requestKeys))
  const unlisted = rows.filter(row => requestKeys(row).length === 0).map(atOf)
  const starts = runStarts(logged)
  const runOf = (at: number): number => starts.filter(start => start <= at).length
  // Rows that hold the check, by the run they were written in.
  const checked = rows.filter(row => !isRebuilt(row) && typeof row.sessionCostDeltaUsd === 'number').map(row => ({ at: atOf(row), run: runOf(atOf(row)) }))

  return prompts.filter((prompt, i) => {
    if (promptKeys(prompt).some(key => keys.has(key))) {
      return false
    }

    const from = prompt.startedAt ?? prompt.endedAt
    const until = prompts[i + 1]?.startedAt ?? Infinity

    if (from === undefined) {
      return true
    }

    if (unlisted.some(at => at >= from && at < until)) {
      return false
    }

    const run = runOf(from)

    return !checked.some(row => row.at > from && row.run === run)
  })
}

function stepsOf(prompt: PastPrompt): PricedStep[] {
  return prompt.requests.map((request, index) => {
    const tokens = {
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
      cacheReadTokens: request.cacheReadTokens,
      cacheCreationTokens: request.cacheCreationTokens,
    }
    const reasoningTokens = Math.min(tokens.outputTokens, request.thinkingTokens ?? 0)
    const writes5m = Math.min(tokens.cacheCreationTokens, request.cacheWrite5mTokens ?? 0)
    const at = request.at ?? 0

    return {
      index,
      model: request.model,
      requestedModel: request.model,
      tokens,
      hasUsage: true,
      stopReason: null,
      toolUses: request.toolUses,
      chars: { thinking: 0, text: 0, toolInput: 0 },
      startedAt: at,
      endedAt: at,
      cacheLost: request.cacheLost,
      isCold: request.cacheLost >= MIN_CACHE_LOST,
      isInTranscript: true,
      reasoningTokens,
      reasoningMethod: 'reported',
      cacheWrite5mTokens: writes5m,
      cacheWrite1hTokens: tokens.cacheCreationTokens - writes5m,
      isFast: request.isFast,
      isUsOnly: request.isUsOnly,
      parts: costParts({ ...tokens, cacheWrite5mTokens: writes5m, reasoningTokens, isFast: request.isFast, isUsOnly: request.isUsOnly }, request.model),
    }
  })
}

/**
 * Each prompt's subagents, by when their requests were answered: a request
 * counts under the prompt that was the latest when it ended, as a recorded
 * one does. Requests at or after `before` are left to the running session.
 */
export function agentsByPrompt(
  prompts: readonly PastPrompt[],
  agents: readonly PastAgent[],
  before?: number,
): Array<SubagentSummary | undefined> {
  const starts = prompts.map(prompt => prompt.startedAt ?? prompt.endedAt ?? 0)
  // The prompt a moment falls under: the last one started by then.
  const promptAt = (at: number): number => {
    let found = 0

    for (let i = 0; i < starts.length; i += 1) {
      if ((starts[i] ?? 0) <= at) {
        found = i
      }
    }

    return found
  }
  const byPrompt: PricedAgent[][] = prompts.map(() => [])

  for (const agent of agents) {
    const entries = agent.entries.filter(entry => entry.at !== undefined && (before === undefined || entry.at < before))
    const perPrompt = new Map<number, PricedStep[]>()
    let cached: number | undefined

    entries.forEach((entry, index) => {
      const cacheLost = cacheLostOf(cached, entry)
      cached = cachedAfter(entry)
      const model = entry.model ?? ''
      const reasoningTokens = Math.min(entry.outputTokens, entry.thinkingTokens ?? 0)
      const writes5m = Math.min(entry.cacheCreationTokens, entry.cacheWrite5mTokens ?? 0)
      const tokens = {
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        cacheReadTokens: entry.cacheReadTokens,
        cacheCreationTokens: entry.cacheCreationTokens,
      }
      const at = entry.at ?? 0
      const step: PricedStep = {
        index,
        model,
        requestedModel: model,
        tokens,
        hasUsage: true,
        stopReason: null,
        toolUses: 0,
        chars: { thinking: 0, text: 0, toolInput: 0 },
        startedAt: at,
        endedAt: at,
        cacheLost,
        isCold: cacheLost >= MIN_CACHE_LOST,
        isInTranscript: true,
        reasoningTokens,
        reasoningMethod: 'reported',
        cacheWrite5mTokens: writes5m,
        cacheWrite1hTokens: tokens.cacheCreationTokens - writes5m,
        isFast: entry.isFast,
        isUsOnly: entry.isUsOnly,
        parts: costParts({ ...tokens, cacheWrite5mTokens: writes5m, reasoningTokens, isFast: entry.isFast, isUsOnly: entry.isUsOnly }, model),
      }
      const i = promptAt(at)
      perPrompt.set(i, [...(perPrompt.get(i) ?? []), step])
    })

    const first = entries[0]?.at
    const last = entries.at(-1)?.at

    for (const [i, steps] of perPrompt) {
      byPrompt[i]?.push({
        agent: {
          id: agent.id,
          steps: [],
          starts: first !== undefined && promptAt(first) === i ? 1 : 0,
          runs: last !== undefined && promptAt(last) === i ? 1 : 0,
          isRunning: false,
          tools: {},
          offset: 0,
          seen: new Set(),
        },
        steps,
        ...(agent.type === undefined ? {} : { type: agent.type }),
        ...(agent.description === undefined ? {} : { description: agent.description }),
      })
    }
  }

  return byPrompt.map(summarise)
}

/** What a rebuilt row leaves out: only the hooks measure these. */
const UNMEASURED = [
  'turnId',
  'reason',
  'requestedModel',
  'effort',
  'tools',
  'toolResultTokensEst',
  'thinkingChars',
  'answerChars',
  'toolInputChars',
  'repeatReads',
  'isCorrection',
  'contextWindow',
  'contextPct',
  'contextAfterTokens',
  'contextAfterPct',
  'sessionCostUsd',
  'sessionCostDeltaUsd',
  'engineDiffUsd',
  'unattributedUsd',
  'overUsd',
] as const

/**
 * One past prompt as a prompt row, marked as rebuilt. The prompt's text is
 * kept only where the person has prompt text stored.
 */
export function rebuiltRow(prompt: PastPrompt, promptNo: number, includeText: boolean, subagents?: SubagentSummary): Row {
  const steps = stepsOf(prompt)
  const endedAt = prompt.endedAt ?? prompt.startedAt ?? 0
  const hasText = includeText && prompt.text !== ''
  const built = buildPromptRow({
    at: new Date(endedAt).toISOString(),
    promptNo,
    turnId: '',
    reason: '',
    durationMs: prompt.startedAt === undefined ? 0 : Math.max(0, endedAt - prompt.startedAt),
    ...(hasText ? { label: labelOf(prompt.text), prompt: prompt.text.slice(0, 2000) } : {}),
    steps,
    tools: {},
    idleBeforeMs: prompt.idleMs,
    repeatReads: 0,
    isCorrection: false,
    transcriptRequests: steps.length,
    subagents,
    engine: {},
  })
  const row: Row = { ...built.row, source: REBUILT }

  for (const field of UNMEASURED) {
    delete row[field]
  }

  // Thinking is told from the answer only where the API reported it.
  if (!prompt.requests.some(request => request.thinkingTokens !== undefined)) {
    delete row.reasoningMethod
  }

  return row
}

/**
 * The rows for the past prompts the log lacks, each numbered by its place
 * among all the session's prompts, in the order they were sent.
 */
export function rebuildMissing(
  prompts: readonly PastPrompt[],
  logged: readonly Row[],
  includeText: boolean,
  agents: ReadonlyArray<SubagentSummary | undefined> = [],
): Row[] {
  const missing = new Set(unrecorded(prompts, logged))
  const recorded = promptsInOrder(logged).map(atOf)
  const rows: Row[] = []

  prompts.forEach((prompt, i) => {
    if (!missing.has(prompt)) {
      return
    }

    const endedAt = prompt.endedAt ?? prompt.startedAt ?? 0
    const before = recorded.filter(at => at <= endedAt).length + rows.length

    rows.push(rebuiltRow(prompt, before + 1, includeText, agents[i]))
  })

  return rows
}

function tokenPartsOf(value: unknown): TokenParts {
  const parts = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

  return { input: num(parts.input), cacheRead: num(parts.cacheRead), cacheWrite: num(parts.cacheWrite), reasoning: num(parts.reasoning), answer: num(parts.answer) }
}

const costPartsOf = (value: unknown): CostParts => tokenPartsOf(value)

/**
 * A logged prompt row as the band's bar. `window` stands in where the row
 * does not say how large the context window was.
 */
export function barOf(row: Row, n: number, window: number): CostRow {
  const subagents = typeof row.subagents === 'object' && row.subagents !== null ? (row.subagents as { tokens?: unknown }) : undefined
  const agentTokens = tokenPartsOf(subagents?.tokens)
  const output = num(row.outputTokens)
  const reasoning = num(row.reasoningTokens)
  const text = typeof row.label === 'string' && row.label !== '' ? row.label : typeof row.prompt === 'string' && row.prompt !== '' ? labelOf(row.prompt) : `#${n}`
  const contextTokens = num(row.contextAfterTokens) || num(row.contextTokens)
  const contextWindow = num(row.contextWindow) || window
  const bar: CostRow = {
    n,
    label: text,
    tokens: {
      input: num(row.inputTokens),
      cacheRead: num(row.cacheReadTokens),
      cacheWrite: num(row.cacheCreationTokens),
      reasoning,
      answer: typeof row.answerTokens === 'number' ? num(row.answerTokens) : Math.max(0, output - reasoning),
    },
    subagentTokens: tokenTotal(agentTokens),
    subagentCacheRead: agentTokens.cacheRead,
    parts: costPartsOf(row.estCostParts),
    subagentUsd: num(row.estSubagentUsd),
    unattributedUsd: num(row.unattributedUsd),
    overUsd: num(row.overUsd),
    requests: num(row.requests),
  }

  if (contextTokens > 0 && contextWindow > 0) {
    bar.context = { tokens: contextTokens, window: contextWindow }
  }

  if (num(row.cacheLostTokens) > 0) {
    bar.cacheLost = num(row.cacheLostTokens)
  }

  if (num(row.cacheKeptTokens) > 0) {
    bar.cacheKept = num(row.cacheKeptTokens)
  }

  if (isRebuilt(row)) {
    bar.isRebuilt = true
  }

  return bar
}

/** What a session's rows say the band should show when the chat is opened again. */
export type Restored = {
  /** Every prompt's bar, oldest first, numbered from 1. */
  bars: CostRow[]
  /** What the last request left in the cache: the next one's miss is told from it. */
  cachedTokens?: number
}

export function restore(rows: readonly Row[], window: number): Restored {
  const prompts = promptsInOrder(rows)
  const last = prompts.at(-1)
  const detail = last !== undefined && Array.isArray(last.requestDetail) ? (last.requestDetail.at(-1) as unknown) : undefined
  const cachedTokens = Array.isArray(detail) ? num(detail[1]) + num(detail[2]) : 0

  return {
    bars: prompts.map((row, i) => barOf(row, i + 1, window)),
    ...(cachedTokens > 0 ? { cachedTokens } : {}),
  }
}

/** When the session's last prompt ended, for its place in the viewer's list. */
export function lastPromptAt(rows: readonly Row[]): number | undefined {
  const last = promptsInOrder(rows).at(-1)

  return last === undefined ? undefined : atOf(last)
}
