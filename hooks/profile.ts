// What the mod learns from the person's own past sessions, for the new-chat
// hint: how many requests their prompts take, how fast a context grows, what
// a new chat reads back in its first prompt, how long their sessions last,
// how often they are away longer than the cache lives, and from what context
// size their answers start to slip. Pure: the log folder is read by the
// recorder, which keeps one short summary per session in history.json.
//
// Every figure needs enough history behind it. Below that it is left
// undefined, and the hint goes on as before: nothing is guessed.

import type { Row } from './rows'

/** The summaries' file, in the log folder. */
export const HISTORY_FILE = 'history.json'
const HISTORY_VERSION = 1

/** Sessions needed before what a new chat reads back, or how long sessions last, counts. */
export const MIN_SESSIONS = 5
/** Prompts needed before the mean requests or the growth per prompt counts. */
export const MIN_PROMPTS = 20
/** Gaps between prompts needed before the chance of a lapse counts. */
export const MIN_GAPS = 20
/** Prompts with slip signals needed before a slip point is looked for. */
export const MIN_SLIP_PROMPTS = 120
/** ...and in each band of SLIP_STEP tokens compared. */
export const MIN_SLIP_GROUP = 20
/** Slip points are looked for in steps of this many tokens, from this many. */
export const SLIP_STEP = 25_000
export const MIN_SLIP_TOKENS = 50_000

/** One prompt, as much of it as the learning needs. */
export type PromptPoint = {
  n: number
  /** The context once it was answered. */
  context?: number
  /** Time since the request before it ended. */
  idleMs?: number
  requests?: number
  /** Signs the answers slipped: repeat reads, a correction, an interrupt. Absent on rows from before they were counted. */
  slip?: number
}

export type SessionSummary = {
  /** The source's modification time when it was summed up: another one means read it again. */
  mtimeMs: number
  /** Summed up from Claude Code's transcript (else from the mod's own log), and that file's size. */
  source?: 'transcript'
  size?: number
  /** What was loaded before the first prompt. */
  preloaded?: number
  /** Its first prompt was a handoff prompt pasted in. */
  fromHandoff?: boolean
  prompts: PromptPoint[]
}

export type Slip = { tokens: number } | 'none'

export type Profile = {
  sessions: number
  requestsPerPrompt?: number
  /** The median growth of the context from one prompt to the next. */
  growthPerPrompt?: number
  /** What a new chat reads back in its first prompt, beyond a prompt's usual growth. */
  rebuildTokens?: number
  /** Gaps between prompts, shortest first. */
  gaps: number[]
  /** Prompts per session. */
  lengths: number[]
  /** From what context the answers slip; 'none' where enough history shows no rise. */
  slip?: Slip
}

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) {
    return undefined
  }

  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)

  return sorted.length % 2 === 1 ? sorted[middle] : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/** The JSON rows of a log segment; a line that does not parse is skipped. */
export function parseLogRows(text: string): Row[] {
  const rows: Row[] = []

  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      continue
    }

    try {
      const row = JSON.parse(line) as unknown

      if (typeof row === 'object' && row !== null && typeof (row as Row).kind === 'string') {
        rows.push(row as Row)
      }
    } catch {
      continue
    }
  }

  return rows
}

/** The slip signals a prompt row carries, or undefined on a row from before they were counted. */
export function slipOf(row: Row): number | undefined {
  const repeats = num(row.repeatReads)

  if (repeats === undefined) {
    return undefined
  }

  return repeats + (row.isCorrection === true ? 1 : 0) + (row.reason === 'aborted' ? 1 : 0)
}

/** One session's log rows, summed up. */
export function summariseRows(rows: readonly Row[], mtimeMs: number): SessionSummary {
  const summary: SessionSummary = { mtimeMs, prompts: [] }

  for (const row of rows) {
    if (row.kind === 'context' && row.promptNo === 0) {
      const preloaded = num(row.preloadedTokens)

      if (preloaded !== undefined) {
        summary.preloaded = preloaded
      }
    }

    if (row.kind !== 'prompt' || num(row.promptNo) === undefined) {
      continue
    }

    if (row.promptNo === 1 && row.fromHandoff === true) {
      summary.fromHandoff = true
    }

    const point: PromptPoint = { n: row.promptNo as number }
    const context = num(row.contextAfterTokens) ?? num(row.contextTokens)
    const idleMs = num(row.idleBeforeMs)
    const requests = num(row.requests)
    const slip = slipOf(row)

    summary.prompts.push({
      ...point,
      ...(context === undefined || context === 0 ? {} : { context }),
      ...(idleMs === undefined ? {} : { idleMs }),
      ...(requests === undefined || requests === 0 ? {} : { requests }),
      ...(slip === undefined ? {} : { slip }),
    })
  }

  summary.prompts.sort((a, b) => a.n - b.n)

  return summary
}

/** history.json's sessions; none where it is missing or from another version. */
export function parseHistory(text: string): Record<string, SessionSummary> {
  try {
    const parsed = JSON.parse(text) as { version?: unknown; sessions?: unknown }

    if (parsed.version === HISTORY_VERSION && typeof parsed.sessions === 'object' && parsed.sessions !== null) {
      return parsed.sessions as Record<string, SessionSummary>
    }
  } catch {
    // Missing or broken: summed up again from the logs.
  }

  return {}
}

export function historyText(sessions: Record<string, SessionSummary>): string {
  return `${JSON.stringify({ version: HISTORY_VERSION, sessions })}\n`
}

/** The context's growth from each prompt to the next; compactions and other drops left out. */
export function growths(contexts: ReadonlyArray<number | undefined>): number[] {
  const out: number[] = []

  for (let i = 1; i < contexts.length; i += 1) {
    const before = contexts[i - 1]
    const after = contexts[i]

    if (before !== undefined && after !== undefined && after >= before) {
      out.push(after - before)
    }
  }

  return out
}

/**
 * From what context the answers slip: the smallest size where the share of
 * prompts with a slip signal is clearly higher (half again, and at least 5
 * points) than in the smallest third of contexts, both in the band of
 * SLIP_STEP tokens from there and in everything above it. 'none' where no
 * band of enough prompts shows it.
 */
export function learnSlip(points: readonly PromptPoint[]): Slip | undefined {
  const known = points
    .filter((point): point is PromptPoint & { context: number; slip: number } => point.context !== undefined && point.slip !== undefined)
    .sort((a, b) => a.context - b.context)

  if (known.length < MIN_SLIP_PROMPTS) {
    return undefined
  }

  const share = (group: readonly { slip: number }[]): number => group.filter(point => point.slip > 0).length / group.length
  const third = Math.floor(known.length / 3)
  const base = share(known.slice(0, third))
  const floor = known[third]?.context ?? 0
  const bar = Math.max(base * 1.5, base + 0.05)

  const largest = known.at(-1)?.context ?? 0

  for (let at = Math.max(MIN_SLIP_TOKENS, Math.ceil(floor / SLIP_STEP) * SLIP_STEP); at <= largest; at += SLIP_STEP) {
    const band = known.filter(point => point.context >= at && point.context < at + SLIP_STEP)

    if (band.length >= MIN_SLIP_GROUP && share(band) >= bar && share(known.filter(point => point.context >= at)) >= bar) {
      return { tokens: at }
    }
  }

  return 'none'
}

/** Everything the summaries teach, each figure only where enough history stands behind it. */
export function learnProfile(sessions: readonly SessionSummary[]): Profile {
  const used = sessions.filter(session => session.prompts.length > 0)
  const points = used.flatMap(session => session.prompts)
  const requests = points.flatMap(point => (point.requests === undefined ? [] : [point.requests]))
  const steps = used.flatMap(session => growths(session.prompts.map(point => point.context)))
  const growth = steps.length >= MIN_PROMPTS ? median(steps) : undefined
  const gaps = points.flatMap(point => (point.idleMs === undefined ? [] : [point.idleMs])).sort((a, b) => a - b)

  // What a new chat reads in its first prompt: from chats started with a
  // handoff once there are enough, else from every new chat.
  const firsts = (list: readonly SessionSummary[]): number[] =>
    list.flatMap(session => {
      const first = session.prompts.find(point => point.n === 1)?.context

      return session.preloaded === undefined || first === undefined ? [] : [Math.max(0, first - session.preloaded)]
    })
  const handed = firsts(used.filter(session => session.fromHandoff === true))
  const early = handed.length >= MIN_SESSIONS ? handed : firsts(used)
  const firstGrowth = early.length >= MIN_SESSIONS ? median(early) : undefined

  const profile: Profile = {
    sessions: used.length,
    gaps,
    lengths: used.map(session => Math.max(...session.prompts.map(point => point.n))),
  }

  if (requests.length >= MIN_PROMPTS) {
    profile.requestsPerPrompt = requests.reduce((sum, count) => sum + count, 0) / requests.length
  }

  if (growth !== undefined) {
    profile.growthPerPrompt = Math.round(growth)
  }

  if (firstGrowth !== undefined) {
    profile.rebuildTokens = Math.round(Math.max(0, firstGrowth - (growth ?? 0)))
  }

  const slip = learnSlip(points)

  if (slip !== undefined) {
    profile.slip = slip
  }

  return profile
}

/** The share of past gaps longer than `lifetimeMs`: the chance the cache lapses before the next prompt. */
export function lapseChance(profile: Profile | undefined, lifetimeMs: number): number | undefined {
  if (profile === undefined || profile.gaps.length < MIN_GAPS) {
    return undefined
  }

  return profile.gaps.filter(gap => gap > lifetimeMs).length / profile.gaps.length
}

/** The prompts a session that has reached prompt `n` usually has left, from sessions that went past it. */
export function promptsLeft(profile: Profile | undefined, n: number): number | undefined {
  const longer = (profile?.lengths ?? []).filter(length => length > n)

  return longer.length < MIN_SESSIONS ? undefined : median(longer.map(length => length - n))
}

/**
 * A prompt that corrects the answer before it: it opens with a no, or says
 * the model forgot, missed or broke something. Only this verdict is kept,
 * never the text.
 */
export function isCorrection(text: string): boolean {
  const words = text.trim().toLowerCase().replace(/[’‘]/g, "'")

  return (
    /^(no|nope|wrong|undo|revert|stop)\b/.test(words) ||
    /^(that's|that is|this is|it's|it is) (not|wrong|still)\b/.test(words) ||
    /^not (what|quite|right)\b/.test(words) ||
    /^still (not|wrong|broken|failing|the same)\b/.test(words) ||
    /^why did you\b/.test(words) ||
    /\b(as i (said|mentioned)|i already (said|told|asked)|i told you|i asked you to|you (forgot|missed|ignored|broke|didn't|did not))\b/.test(words)
  )
}

const opening = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200)

/** A first prompt that pastes in a saved handoff: it holds the handoff's opening. */
export function isFromHandoff(prompt: string, handoffs: readonly string[]): boolean {
  const said = prompt.replace(/\s+/g, ' ')

  return handoffs.some(text => opening(text).length >= 40 && said.includes(opening(text)))
}
