// The session's recorder: what the hooks saw, turned into rows and bars.
//
// register.tsx calls these methods from its hooks. Everything slow (reading
// the transcript, pricing, writing) runs on the logbook's queue after the
// hook has returned, so a turn's end is never held up and a failure here
// never reaches Claude Code.

import type { ModelUsage, SessionCompactInput, TurnStepInput, TurnStepResult } from 'claude-code'

import { FS_READ_LIMIT, readDigest, readTitle, readTranscript, sizeOf, slashes } from './io'
import type { Host } from './io'
import { Logbook } from './logbook'
import type { Imported } from './logbook'
import type { Ports } from './ports'
import { costParts, total } from './pricing'
import { buildCompactRow, buildContextRow, buildHandoffRow, buildKeepWarmRow, buildPromptRow, buildRequestRows, labelOf, preloadedOf } from './rows'
import type { Row } from './rows'
import { REQUEST_FILE, SETTINGS_FILE, parseRequest, settingsScript } from './request'
import type { SettingsRequest } from './request'
import { adviceFor, adviceNotice, isFresh, isHandoffWorthIt } from './advice'
import { tokensShort } from './format'
import { HANDOFF_PROMPT, failureText, handoffPath, textTokens } from './handoff'
import { summariseDigest } from './digest'
import { START, agentsByPrompt, dropSuperseded, lastPromptAt, pastPrompts, rebuildMissing, restore, unrecorded } from './history'
import type { PastAgent } from './history'
import { HISTORY_FILE, historyText, isCorrection, isFromHandoff, learnProfile, parseHistory, parseLogRows, summariseRows } from './profile'
import type { Profile, SessionSummary } from './profile'
import { FIVE_MINUTES, KEEP_WARM_ON, MAX_ROWS, ONE_HOUR, initialCache } from './state'
import { MIN_CACHE_LOST, cacheLostOf, cachedAfter, contextOf, mergeTools, noTokens, priceStep, tokenParts, tokenTotal } from './steps'
import type { CharCounts, Step, ToolStat } from './steps'
import { Agents, priceAgents, summarise } from './subagents'
import { matchSteps } from './transcript'
import type { TranscriptEntry } from './transcript'
import { WARM_PROMPT, isLapsing, isWarmDue, readClock, warmOutcome, warmedClock } from './warm'
import type { CacheClock, CostRow } from '../types'

export type Config = {
  recordRequests: boolean
  includePromptText: boolean
  /** Empty: `<claudeDir>/token-usage-anatomy`. */
  logDir: string
  /** Keep-warm requests after the last prompt; 0 sends none. */
  keepWarm: number
  /** Write a handoff in the cache's last minute, once any keep-warm requests are used up. Off until turned on. */
  autoHandoff: boolean
}

/** What asking for a handoff prompt came to. */
export type HandoffResult =
  | { isWritten: true; path: string; text: string; tokens: number; costUsd: number; isReused: boolean }
  | { isWritten: false; reason: string }

type Turn = {
  turnId: string
  text: string
  startedAt: number
  /** The transcript's size when the turn began: its responses come after. */
  transcriptOffset?: number
  steps: Step[]
  tools: Record<string, ToolStat>
  idleBeforeMs?: number
  /** Keep-warm requests sent since the prompt before. */
  keepWarm?: KeepWarmSum
  /** What the first request read from a cache kept warm past its lifetime. */
  cacheKept?: number
  /** What handoff prompts written since the prompt before cost. */
  handoffUsd?: number
  /** Reads of a file already read, and not changed since, in this session. */
  repeatReads: number
}

/** Tools that change the file they name: a read after one is no repeat. */
const WRITING_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

/** What a tool call names, for telling a repeat read: kept in memory only. */
export type ToolTarget = { path: string; range?: string }

/** The plugin store's key for when a session started reading past transcripts. */
const LEARNING_KEY = 'learningSince'
/** Another session's reading is taken as still running for this long. */
const LEARNING_CLAIM_MS = 30 * 60_000

/**
 * Another session's transcript is left alone until it has been quiet this
 * long: until then the session may be running, and records itself.
 */
const SETTLED_MS = 60 * 60_000
/** The plugin store's key for the sessions rebuilt from their transcripts (see Imported). */
const IMPORTED_KEY = 'imported'
/** Rebuilt rows are written this many at a time, so no log segment outgrows its limit. */
const IMPORT_BATCH = 40

/** How many saved handoffs a first prompt is compared with, newest first. */
const HANDOFFS_COMPARED = 30

type KeepWarmSum = { requests: number; cacheReadTokens: number; costUsd: number }

type Context = { ports: Ports; host: Host; logbook: Logbook }

export type TurnEnd = {
  turnId: string
  reason: string
  durationMs: number
  usage?: ModelUsage & { model: string }
}

/** How often the transcript is read again while it catches up with the hooks. */
const TRANSCRIPT_ATTEMPTS = 5
const TRANSCRIPT_RETRY_MS = 250

const iso = (ms: number): string => new Date(ms).toISOString()

function tokensOf(usage: ModelUsage | null | undefined): Step['tokens'] {
  if (usage === null || usage === undefined) {
    return noTokens()
  }

  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens,
    cacheCreationTokens: usage.cache_creation_input_tokens,
  }
}

function importsOf(value: unknown): Record<string, Imported> {
  const out: Record<string, Imported> = {}

  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const { at, mtimeMs } = (typeof item === 'object' && item !== null ? item : {}) as { at?: unknown; mtimeMs?: unknown }

      if (typeof at === 'number' && typeof mtimeMs === 'number') {
        out[key] = { at, mtimeMs }
      }
    }
  }

  return out
}

function stringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {}

  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string') {
        out[key] = item
      }
    }
  }

  return out
}

/** The log folder a configured `logDir` names, `~` expanded. */
export function logFolder(config: Config, host: Host): string {
  const configured = config.logDir.replace(/^~(?=$|[\\/])/, host.home)

  return configured === '' ? `${host.claudeDir}/token-usage-anatomy` : slashes(configured)
}

export class Recorder {
  private context: Context | undefined
  private turn: Turn | undefined
  private readonly agents = new Agents()
  private lastRequestEndAt: number | undefined
  /** When the main loop's last request was sent: the cache's lifetime runs from then. */
  private lastRequestAt: number | undefined
  private hasCompacted = false
  /** The session's past is being read: a prompt that ends meanwhile is numbered after it. */
  private isRestoring = false
  private isWarming = false
  private hasHinted = false
  private hasSuggested = false
  /** What handoff prompts cost since the last prompt, for that prompt's row. */
  private handoffUsd = 0
  /** The prompt an automatic handoff was last tried after: once each. */
  private autoHandoffFor: number | undefined
  /** Keep-warm requests since the last prompt, for that prompt's row. */
  private warmed: KeepWarmSum | undefined
  private pendingTranscript: string | undefined
  /** Files the main loop has read this session (path and range), until changed or compacted away. */
  private readonly reads = new Set<string>()
  /** What the person's past sessions teach, once read. */
  private learned: Profile | undefined

  constructor(private readonly config: Config) {}

  /** What the person's past sessions teach, once the log folder has been read. */
  get profile(): Profile | undefined {
    return this.learned
  }

  /** The log folder, once the session has started. */
  get logDir(): string | undefined {
    return this.context?.logbook.dir
  }

  /** Writes keep-warm and the automatic handoff as they stand where the viewer page reads them. */
  async writeSettings(): Promise<void> {
    const logbook = this.context?.logbook

    await logbook?.enqueue('write the settings', () => logbook.writeIfChanged(`${logbook.dir}/${SETTINGS_FILE}`, settingsScript(this.config)))
  }

  /** What the viewer page asked for through its switches: nothing where it wrote no file. */
  async readRequest(): Promise<SettingsRequest> {
    if (this.context === undefined) {
      return {}
    }

    const { ports, logbook } = this.context
    const path = `${logbook.dir}/${REQUEST_FILE}`

    return (await ports.fs.exists(path)) ? parseRequest(await ports.fs.readText(path)) : {}
  }

  /**
   * Session start (and every hot reload): take the ports, install the log
   * folder's files, note the cost so far, bring back the session's past,
   * snapshot the context.
   */
  async start(ports: Ports, host: Host, isInteractive: boolean): Promise<void> {
    const logbook = new Logbook(ports, host, logFolder(this.config, host))
    this.context = { ports, host, logbook }
    // What the transcript holds from before now is the session's past.
    const startedAt = await ports.now()

    if (this.pendingTranscript !== undefined) {
      const path = this.pendingTranscript
      this.pendingTranscript = undefined
      await ports.state.transcriptPath.set(() => path)
    }

    logbook.setTitles(stringRecord(await ports.store.get('titles')))
    logbook.setImports(importsOf(await ports.store.get(IMPORTED_KEY)))

    void logbook.enqueue('refresh the log folder', async () => {
      await logbook.refresh()
      await this.backfillTitles()
    })
    // Off the log's queue: the first run can take minutes, and prompts must still be written.
    void this.learn().catch(error => ports.debug(`token-usage-anatomy: learn from past sessions: ${String(error)}`))

    if ((await ports.state.sessionUsd.get()) === null) {
      const usage = await ports.session.usage()
      await ports.state.sessionUsd.set(() => usage.cost?.usd ?? 0)
    }

    if ((await ports.state.transcriptPath.get()) === null) {
      const found = await this.locateTranscript(await ports.session.id())

      if (found !== undefined) {
        await ports.state.transcriptPath.set(() => found)
      }
    }

    // A new process, not a hot reload: nothing recorded and no request seen
    // yet. A chat opened again gets its bars back, and the prompts the log
    // lacks are rebuilt from the transcript.
    const isNew =
      (await ports.state.promptNo.get()) === 0 &&
      (await ports.state.rows.get()).length === 0 &&
      (await ports.state.cache.get()).cachedTokens === undefined

    if (isNew) {
      this.isRestoring = true
      void logbook.enqueue('bring back the session\'s past', async () => {
        try {
          await this.restore(startedAt)
        } finally {
          this.isRestoring = false
        }

        // Where this run begins: a prompt the mod misses from here on is
        // counted by the next row's check, not rebuilt (see history.ts).
        await logbook.append(await ports.session.id(), [{ kind: START, at: iso(startedAt) }])

        if (isInteractive) {
          await this.snapshot(await ports.state.promptNo.get())
        }
      })
    } else if (isInteractive && (await ports.state.promptNo.get()) === 0) {
      void logbook.enqueue('snapshot the context', () => this.snapshot(0))
    }
  }

  /** A session's rows as its log holds them, oldest segment first. */
  private async loggedRows(sessionId: string): Promise<Row[]> {
    if (this.context === undefined) {
      return []
    }

    return (await this.context.logbook.readSegments(sessionId)).flatMap(parseLogRows)
  }

  /** A session's subagents' requests, from the transcripts kept beside its own. */
  private async pastAgents(transcript: string): Promise<PastAgent[]> {
    if (this.context === undefined) {
      return []
    }

    const { ports, host } = this.context
    const folder = `${slashes(transcript).replace(/\.jsonl$/, '')}/subagents`
    const agents: PastAgent[] = []

    for (const file of await ports.fs.list(folder).catch(() => [])) {
      const id = /^agent-(.+)\.jsonl$/.exec(file.name)?.[1]

      if (file.kind !== 'file' || id === undefined) {
        continue
      }

      const path = `${folder}/${file.name}`
      const read = await readTranscript(ports, host, path, 0)

      if (read === undefined || read.entries.length === 0) {
        continue
      }

      let meta: Record<string, unknown> = {}

      try {
        meta = JSON.parse(await ports.fs.readText(path.replace(/\.jsonl$/, '.meta.json'))) as Record<string, unknown>
      } catch {
        // No meta file: the agent is listed without a type.
      }

      agents.push({
        id,
        entries: read.entries,
        ...(typeof meta.agentType === 'string' ? { type: meta.agentType } : {}),
        ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
      })
    }

    return agents
  }

  /**
   * Rebuilds the prompts a session's log lacks from its transcript's digest
   * and writes them to the log, marked as rebuilt. Answers every row the
   * session then has, and how many were added. Call inside `enqueue`.
   */
  private async fillIn(sessionId: string, transcript: string, digest: string, before?: number): Promise<{ rows: Row[]; added: number }> {
    const logged = await this.loggedRows(sessionId)

    if (this.context === undefined) {
      return { rows: logged, added: 0 }
    }

    const prompts = pastPrompts(digest, before)

    if (unrecorded(prompts, logged).length === 0) {
      return { rows: logged, added: 0 }
    }

    const agents = agentsByPrompt(prompts, await this.pastAgents(transcript), before)
    const added = rebuildMissing(prompts, logged, this.config.includePromptText, agents)

    for (let i = 0; i < added.length; i += IMPORT_BATCH) {
      await this.context.logbook.append(sessionId, added.slice(i, i + IMPORT_BATCH))
    }

    return { rows: [...logged, ...added], added: added.length }
  }

  /**
   * A chat opened again in a new process: its bars from the log, the
   * prompts the log lacks rebuilt from the transcript first, and the
   * numbering carried on. `before` is when this process started: what the
   * transcript holds from then on is recorded as it happens.
   */
  private async restore(before: number): Promise<void> {
    if (this.context === undefined) {
      return
    }

    const { ports, host } = this.context
    const sessionId = await ports.session.id()
    const transcript = await ports.state.transcriptPath.get()
    const size = transcript === null ? undefined : await sizeOf(ports, transcript)
    const digest = transcript === null || size === undefined ? undefined : await readDigest(ports, host, transcript, size)
    const rows = transcript === null || digest === undefined ? await this.loggedRows(sessionId) : (await this.fillIn(sessionId, transcript, digest, before)).rows
    const restored = restore(rows, (await ports.session.usage()).context.window)

    if (restored.bars.length === 0) {
      return
    }

    await ports.state.rows.set(() => restored.bars.slice(-MAX_ROWS))
    await ports.state.promptNo.set(() => restored.bars.length)
    // The next request's cache miss is told from what the last one left.
    // The countdown stays off: how long ago the cache was last read, and
    // how many keep-warm requests were spent on it, is not known here.
    await ports.state.cache.set(cache => (cache.cachedTokens === undefined && restored.cachedTokens !== undefined ? { ...cache, cachedTokens: restored.cachedTokens } : cache))
  }

  /** The transcript's path, from a settings-hook event; kept until start if it comes first. */
  async setTranscript(path: string | undefined): Promise<void> {
    if (path === undefined || path === '') {
      return
    }

    if (this.context === undefined) {
      this.pendingTranscript = slashes(path)

      return
    }

    await this.context.ports.state.transcriptPath.set(() => slashes(path))
  }

  setAgentTranscript(agentId: string, path: string | undefined): void {
    if (path !== undefined && path !== '') {
      this.agents.get(agentId).transcriptPath = slashes(path)
    }
  }

  async turnStart(turnId: string, text: string, agentId: string | undefined): Promise<void> {
    if (agentId !== undefined) {
      this.agents.started(agentId)

      return
    }

    if (this.context === undefined) {
      return
    }

    const { ports } = this.context
    const path = await ports.state.transcriptPath.get()
    this.turn = {
      turnId,
      text,
      startedAt: await ports.now(),
      transcriptOffset: path === null ? undefined : await sizeOf(ports, path),
      steps: [],
      tools: {},
      repeatReads: 0,
    }
  }

  async step(e: TurnStepInput, result: TurnStepResult, chars: CharCounts, startedAt: number, endedAt: number) {
    const usage = result.usage
    const tokens = tokensOf(usage)
    const agent = e.agentId === undefined ? undefined : this.agents.get(e.agentId)
    const cacheBefore = agent !== undefined || this.context === undefined ? undefined : await this.context.ports.state.cache.get()
    const previousCached = agent !== undefined ? agent.cachedTokens : cacheBefore?.cachedTokens
    const cacheLost = usage === null ? 0 : cacheLostOf(previousCached, tokens)
    const step: Step = {
      index: e.index,
      model: usage?.model ?? e.model,
      requestedModel: e.model,
      effort: e.effort,
      tokens,
      hasUsage: usage !== null,
      stopReason: result.stopReason,
      toolUses: result.toolUses.length + (result.serverToolUses?.length ?? 0),
      chars,
      startedAt,
      endedAt,
      cacheLost,
      isCold: cacheLost >= MIN_CACHE_LOST,
    }

    if (agent !== undefined) {
      agent.steps.push(step)

      if (usage !== null) {
        agent.cachedTokens = cachedAfter(tokens)
      }

      return
    }

    if (usage !== null && this.context !== undefined) {
      const cachedTokens = cachedAfter(tokens)
      await this.context.ports.state.cache.set(cache => ({ ...cache, cachedTokens }))
    }

    const turn = this.turn?.turnId === e.turnId ? this.turn : undefined

    if (turn === undefined) {
      return
    }

    if (turn.steps.length === 0) {
      if (this.lastRequestEndAt !== undefined) {
        turn.idleBeforeMs = Math.max(0, startedAt - this.lastRequestEndAt)
      }

      turn.keepWarm = this.warmed
      this.warmed = undefined
      turn.handoffUsd = this.handoffUsd
      this.handoffUsd = 0

      // Sent after the cache's own lifetime had run out, and it still read
      // the cache: keep-warm requests held it.
      if (usage !== null && !step.isCold && cacheBefore?.keptFrom !== undefined && startedAt > cacheBefore.keptFrom) {
        turn.cacheKept = Math.min(tokens.cacheReadTokens, previousCached ?? tokens.cacheReadTokens)
      }
    }

    turn.steps.push(step)

    if (usage !== null) {
      this.lastRequestEndAt = endedAt
      this.lastRequestAt = startedAt

      // Any cache read or write keeps the entry alive for another lifetime,
      // counted from when the request was sent. The person is back, so the
      // keep-warm requests start over.
      if (this.context !== undefined && (tokens.cacheReadTokens > 0 || tokens.cacheCreationTokens > 0)) {
        const model = await this.context.ports.session.model()
        await this.context.ports.state.cache.set(cache => ({
          ...cache,
          expiresAt: startedAt + cache.ttlMs,
          now: endedAt,
          model,
          extends: 0,
          keptFrom: undefined,
        }))
      }
    }
  }

  /**
   * Each second between prompts: when the cache is about to lapse and the
   * limit allows, send the main loop's last request again with one short
   * question, which reads the cache and renews it. With no renewal left (or
   * keep-warm off), the same moment is the last cheap one for a handoff.
   * Never for a subagent's cache, never while a turn runs, never where
   * nobody is looking.
   */
  async keepWarm(now: number, cache: CacheClock): Promise<void> {
    const limit = this.config.keepWarm

    if (this.context === undefined || this.isWarming || this.turn !== undefined || !isLapsing(now, cache)) {
      return
    }

    const isRenewal = isWarmDue(now, cache, limit)

    if (!isRenewal && !this.config.autoHandoff) {
      return
    }

    const { ports, logbook } = this.context
    this.isWarming = true

    try {
      // After /model the cache is another model's: a request now would pay
      // for the whole conversation, which is the cost this is here to avoid.
      if (!(await ports.session.isAttended()) || (cache.model !== undefined && cache.model !== (await ports.session.model()))) {
        return
      }

      // No renewal is left and the cache is about to lapse for good: the
      // last chance to write a handoff while reading it is still cheap.
      if (!isRenewal) {
        await this.autoHandoff(now, cache)

        return
      }

      const sentAt = await ports.now()
      const result = await ports.fork(WARM_PROMPT)
      const usage = 'usage' in result ? result.usage : undefined
      const tokens = usage === undefined ? undefined : tokensOf(usage)
      const outcome = warmOutcome(cache.cachedTokens, tokens)
      const model = await ports.session.model()
      const costUsd = tokens === undefined ? 0 : total(costParts(tokens, model))
      // A prompt sent meanwhile has set the clock itself: leave it alone.
      await ports.state.cache.set(current => (current.expiresAt === cache.expiresAt ? warmedClock(current, outcome, sentAt, limit) : current))

      if (tokens !== undefined && contextOf(tokens) > 0) {
        const sum = this.warmed ?? { requests: 0, cacheReadTokens: 0, costUsd: 0 }
        this.warmed = {
          requests: sum.requests + 1,
          cacheReadTokens: sum.cacheReadTokens + tokens.cacheReadTokens,
          costUsd: sum.costUsd + costUsd,
        }
      }

      const row = buildKeepWarmRow({
        at: iso(sentAt),
        promptNo: await ports.state.promptNo.get(),
        model,
        outcome,
        reason: result.isAnswered ? undefined : result.reason,
        extend: (cache.extends ?? 0) + 1,
        limit,
        ttlMs: cache.ttlMs,
        tokens: tokens ?? noTokens(),
        costUsd,
      })
      const sessionId = await ports.session.id()
      void logbook.enqueue('write a keep-warm request', () => logbook.append(sessionId, [row]))
    } finally {
      this.isWarming = false
    }
  }

  tool(agentId: string | undefined, tool: string, resultChars: number, isError: boolean, target?: ToolTarget): void {
    const tools = agentId === undefined ? this.turn?.tools : this.agents.get(agentId).tools

    if (tools !== undefined) {
      mergeTools(tools, { [tool]: { calls: 1, resultChars, errors: isError ? 1 : 0 } })
    }

    if (agentId === undefined && target !== undefined && !isError) {
      this.noteRead(tool, target)
    }
  }

  /** Counts a read of what the main loop read before and has not changed since. */
  private noteRead(tool: string, target: ToolTarget): void {
    if (WRITING_TOOLS.has(tool)) {
      for (const key of [...this.reads]) {
        if (key.startsWith(`${target.path}\n`)) {
          this.reads.delete(key)
        }
      }

      return
    }

    if (tool !== 'Read') {
      return
    }

    const key = `${target.path}\n${target.range ?? ''}`

    if (this.reads.has(key)) {
      if (this.turn !== undefined) {
        this.turn.repeatReads += 1
      }
    } else {
      this.reads.add(key)
    }
  }

  /** The first prompt holds the opening of a handoff saved in the log folder. */
  private async isFromHandoff(text: string): Promise<boolean> {
    if (this.context === undefined || text.length < 40) {
      return false
    }

    return isFromHandoff(text, await this.savedHandoffs())
  }

  /** The texts of the most recent handoffs saved in the log folder. */
  private async savedHandoffs(): Promise<string[]> {
    if (this.context === undefined) {
      return []
    }

    const { ports, logbook } = this.context
    const folder = `${logbook.dir}/handoffs`
    const saved = (await ports.fs.list(folder).catch(() => []))
      .filter(entry => entry.kind === 'file' && entry.name.endsWith('.md'))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, HANDOFFS_COMPARED)

    return Promise.all(saved.map(entry => ports.fs.readText(`${folder}/${entry.name}`).catch(() => '')))
  }

  /** Claude Code's transcripts of main conversations, newest first. */
  private async transcripts(): Promise<Array<{ id: string; path: string; size: number; mtimeMs: number }>> {
    if (this.context === undefined) {
      return []
    }

    const { ports, host } = this.context
    const projects = `${host.claudeDir}/projects`
    const found: Array<{ id: string; path: string; size: number; mtimeMs: number }> = []

    for (const folder of await ports.fs.list(projects).catch(() => [])) {
      if (folder.kind !== 'dir') {
        continue
      }

      for (const file of await ports.fs.list(`${projects}/${folder.name}`).catch(() => [])) {
        if (file.kind === 'file' && file.name.endsWith('.jsonl')) {
          found.push({ id: file.name.slice(0, -'.jsonl'.length), path: `${projects}/${folder.name}/${file.name}`, size: file.size ?? 0, mtimeMs: file.mtimeMs ?? 0 })
        }
      }
    }

    return found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  }

  /**
   * Sums up each past session once (again when it changed) and learns from
   * them all: from Claude Code's transcripts, which hold every session on
   * this computer, and from the mod's own log for a session whose transcript
   * is gone. The sums are kept in history.json, so a transcript is read
   * once; the first run reads them all, newest first, saving as it goes.
   * One session at a time does the reading; another started meanwhile
   * learns from what is saved. This session is left out: its own rows
   * speak for it.
   *
   * The same reading rebuilds the prompts a past session's log lacks (a
   * chat from before the mod was installed has none), so the viewer shows
   * it; once a transcript has been quiet for an hour, and once for each
   * state of the file.
   */
  private async learn(): Promise<void> {
    if (this.context === undefined) {
      return
    }

    const { ports, host, logbook } = this.context
    const path = `${logbook.dir}/${HISTORY_FILE}`
    const sessionId = await ports.session.id()
    const saved = (await ports.fs.exists(path)) ? parseHistory(await ports.fs.readText(path)) : {}
    const now = await ports.now()
    const claimed = await ports.store.get(LEARNING_KEY)

    if (typeof claimed === 'number' && now - claimed < LEARNING_CLAIM_MS) {
      this.learned = learnProfile(Object.entries(saved).filter(([id]) => id !== sessionId).map(([, summary]) => summary))

      return
    }

    await ports.store.set(LEARNING_KEY, now)

    try {
      const sessions: Record<string, SessionSummary> = {}
      const handoffs = await this.savedHandoffs()
      let isChanged = false
      let imported = 0

      for (const transcript of await this.transcripts()) {
        const known = saved[transcript.id]

        if (transcript.id === sessionId) {
          continue
        }

        const isSettled = now - transcript.mtimeMs >= SETTLED_MS

        if (
          known?.source === 'transcript' &&
          known.size === transcript.size &&
          known.mtimeMs === transcript.mtimeMs &&
          (known.imported === true || !isSettled)
        ) {
          sessions[transcript.id] = known
          continue
        }

        const digest = await readDigest(ports, host, transcript.path, transcript.size)

        if (digest === undefined) {
          if (known !== undefined) {
            sessions[transcript.id] = known
          }

          continue
        }

        if (isSettled) {
          imported += await this.importPast(transcript.id, transcript.path, digest)
        }

        sessions[transcript.id] = {
          ...summariseDigest(digest, transcript.mtimeMs, handoffs),
          source: 'transcript',
          size: transcript.size,
          ...(isSettled ? { imported: true } : {}),
        }
        isChanged = true

        // A long first run keeps what it has done so far.
        if (transcript.size > FS_READ_LIMIT) {
          await ports.fs.write(path, historyText({ ...saved, ...sessions }))
        }
      }

      for (const entry of await logbook.listSessions()) {
        const known = saved[entry.id]

        if (entry.id === sessionId || sessions[entry.id] !== undefined) {
          continue
        }

        if (known !== undefined && known.source === undefined && known.mtimeMs === entry.mtimeMs) {
          sessions[entry.id] = known
          continue
        }

        sessions[entry.id] = summariseRows(dropSuperseded(await this.loggedRows(entry.id)), entry.mtimeMs)
        isChanged = true
      }

      // The sessions just rebuilt get their titles, read from their transcripts.
      if (imported > 0) {
        void logbook.enqueue('title the rebuilt sessions', () => this.backfillTitles())
      }

      if (isChanged || Object.keys(saved).length !== Object.keys(sessions).length) {
        await ports.fs.write(path, historyText(sessions))
      }

      this.learned = learnProfile(Object.values(sessions))
    } finally {
      await ports.store.set(LEARNING_KEY, 0)
    }
  }

  /**
   * Rebuilds a past session's missing prompts on the log's queue, and
   * lists the session by when it last ran. Answers how many rows it added.
   */
  private async importPast(sessionId: string, transcript: string, digest: string): Promise<number> {
    if (this.context === undefined) {
      return 0
    }

    const { ports, logbook } = this.context
    let added = 0

    await logbook.enqueue(`rebuild ${sessionId} from its transcript`, async () => {
      const filled = await this.fillIn(sessionId, transcript, digest)
      const at = lastPromptAt(filled.rows)
      const mtimeMs = await logbook.modifiedAt(sessionId)
      added = filled.added

      if (added === 0 || at === undefined || mtimeMs === undefined) {
        return
      }

      const imports = { ...importsOf(await ports.store.get(IMPORTED_KEY)), [sessionId]: { at, mtimeMs } }
      await ports.store.set(IMPORTED_KEY, imports)
      logbook.setImports(imports)
      await logbook.writeIndex()
    })

    return added
  }

  async compacted(
    e: SessionCompactInput,
    tokensBefore: number | undefined,
    tokensAfter: number | undefined,
    usage: ModelUsage | undefined,
  ): Promise<void> {
    if (e.agentId !== undefined || e.trigger === 'precompute' || this.context === undefined) {
      return
    }

    this.hasCompacted = true
    // What was read is summarised away: reading it again is no repeat.
    this.reads.clear()
    const { ports, logbook } = this.context
    // The conversation was rewritten: what the cache holds no longer starts
    // the next request, so there is nothing to count down or keep warm.
    await ports.state.cache.set(cache => ({ ...cache, expiresAt: null, extends: 0, keptFrom: undefined }))
    const at = iso(await ports.now())
    const model = await ports.session.model()
    const sessionId = await ports.session.id()
    void logbook.enqueue('write the compaction', () =>
      logbook.append(sessionId, [
        buildCompactRow(at, e.trigger, tokensBefore, tokensAfter, usage === undefined ? undefined : { ...usage, model }),
      ]),
    )
  }

  agentEnded(agentId: string): void {
    this.agents.ended(agentId)
  }

  /**
   * A main-loop turn ended: give it a prompt number now, and queue the rest
   * (transcript, pricing, rows) to run after the hook has returned.
   */
  async turnComplete(e: TurnEnd): Promise<void> {
    const turn = this.turn?.turnId === e.turnId ? this.turn : undefined
    this.turn = undefined

    const steps = turn?.steps ?? []

    if (this.context === undefined || (!steps.some(step => step.hasUsage) && e.usage === undefined)) {
      return
    }

    const { logbook } = this.context
    const done: Turn = turn ?? { turnId: e.turnId, text: '', startedAt: 0, steps: [], tools: {}, repeatReads: 0 }

    // The session's past is still being read: the prompt takes its number
    // once that is known, on the same queue, so it comes after them.
    if (this.isRestoring) {
      void logbook.enqueue('write a prompt', async () => this.finish(done, e, await this.nextPromptNo()))

      return
    }

    const promptNo = await this.nextPromptNo()
    void logbook.enqueue(`write prompt ${promptNo}`, () => this.finish(done, e, promptNo))
  }

  /** Takes the next prompt number. */
  private async nextPromptNo(): Promise<number> {
    if (this.context === undefined) {
      return 1
    }

    const { ports } = this.context
    const rows = await ports.state.rows.get()
    const promptNo = Math.max(await ports.state.promptNo.get(), rows.at(-1)?.n ?? 0) + 1
    await ports.state.promptNo.set(() => promptNo)

    return promptNo
  }

  private async readMainEntries(turn: Turn): Promise<TranscriptEntry[] | undefined> {
    if (this.context === undefined) {
      return undefined
    }

    const { ports, host } = this.context
    const path = await ports.state.transcriptPath.get()
    const wanted = turn.steps.filter(step => step.hasUsage)

    if (path === null || turn.transcriptOffset === undefined || wanted.length === 0) {
      return undefined
    }

    let entries: TranscriptEntry[] | undefined

    // The transcript may lag the hooks by a moment: read again until every
    // request is found, or give up and price what is missing from the hooks.
    for (let attempt = 1; attempt <= TRANSCRIPT_ATTEMPTS; attempt += 1) {
      const got = await readTranscript(ports, host, path, turn.transcriptOffset)

      if (got === undefined) {
        return entries
      }

      entries = got.entries.filter(entry => !entry.isSidechain)
      const found = matchSteps(wanted, entries).filter(match => match !== undefined).length

      if (found === wanted.length || attempt === TRANSCRIPT_ATTEMPTS) {
        return entries
      }

      await ports.sleep(TRANSCRIPT_RETRY_MS)
    }

    return entries
  }

  private async finish(turn: Turn, e: TurnEnd, promptNo: number): Promise<void> {
    if (this.context === undefined) {
      return
    }

    const { ports, host, logbook } = this.context
    const at = iso(await ports.now())
    const sessionId = await ports.session.id()

    // 1. Each request, enriched from the transcript and priced on its own.
    const entries = await this.readMainEntries(turn)
    const withUsage = turn.steps.filter(step => step.hasUsage)
    const matched = matchSteps(withUsage, entries ?? [])
    const matchOf = new Map(withUsage.map((step, i) => [step, matched[i]]))
    const priced = turn.steps.map(step => priceStep(step, matchOf.get(step)))

    // 2. Subagents, from their own transcripts.
    const pending = this.agents.pending()
    const transcript = await ports.state.transcriptPath.get()
    const pricedAgents = await priceAgents(ports, host, transcript ?? undefined, pending)
    const subagents = summarise(pricedAgents)

    // 3. The engine's own session cost, to show any gap honestly.
    const usage = await ports.session.usage()
    const engineUsd = usage.cost?.usd
    const previousUsd = await ports.state.sessionUsd.get()
    const deltaUsd = engineUsd === undefined ? undefined : Math.max(0, engineUsd - (previousUsd ?? 0))

    const built = buildPromptRow({
      at,
      promptNo,
      turnId: turn.turnId,
      reason: e.reason,
      durationMs: e.durationMs,
      ...(this.config.includePromptText ? { label: labelOf(turn.text), prompt: turn.text.slice(0, 2000) } : {}),
      steps: priced,
      fallbackUsage: e.usage,
      tools: turn.tools,
      idleBeforeMs: turn.idleBeforeMs,
      keepWarm: turn.keepWarm,
      cacheKeptTokens: turn.cacheKept,
      handoffUsd: turn.handoffUsd,
      repeatReads: turn.repeatReads,
      isCorrection: promptNo > 1 && isCorrection(turn.text),
      ...(promptNo === 1 && (await this.isFromHandoff(turn.text)) ? { fromHandoff: true } : {}),
      transcriptRequests: priced.filter(step => step.isInTranscript).length,
      subagents,
      engine: {
        sessionUsd: engineUsd,
        deltaUsd,
        contextTokens: usage.context.tokens,
        contextWindow: usage.context.window,
      },
    })

    // 4. The band's bar. The label stays in memory; the log gets it only
    // when the person turned on prompt text.
    const bar: CostRow = {
      n: promptNo,
      label: labelOf(turn.text),
      tokens: tokenParts(priced),
      subagentTokens: subagents === undefined ? 0 : tokenTotal(subagents.tokens),
      subagentCacheRead: subagents === undefined ? 0 : subagents.tokens.cacheRead,
      parts: built.parts,
      subagentUsd: built.subagentUsd,
      unattributedUsd: built.unattributedUsd,
      overUsd: built.overUsd,
      requests: priced.length,
    }
    const cacheLost = priced.reduce((sum, step) => sum + (step.isCold ? step.cacheLost : 0), 0)

    if (cacheLost > 0) {
      bar.cacheLost = cacheLost
    }

    if (turn.cacheKept !== undefined && turn.cacheKept > 0) {
      bar.cacheKept = turn.cacheKept
    }
    // The status line's figure, else what the last request was sent.
    const lastStep = priced.at(-1)
    const contextTokens = usage.context.tokens ?? (lastStep === undefined ? undefined : contextOf(lastStep.tokens))

    if (contextTokens !== undefined && usage.context.window > 0) {
      bar.context = { tokens: contextTokens, window: usage.context.window }
    }

    await ports.state.rows.set(rows => [...rows, bar].slice(-MAX_ROWS))

    if (engineUsd !== undefined) {
      await ports.state.sessionUsd.set(() => engineUsd)
    }

    // 5. The log: request rows first (when asked for), then the prompt row.
    const rows: Row[] = []

    if (this.config.recordRequests) {
      rows.push(...buildRequestRows(at, promptNo, turn.turnId, priced))

      for (const item of pricedAgents) {
        rows.push(...buildRequestRows(at, promptNo, turn.turnId, item.steps, item.agent.id))
      }
    }

    rows.push(built.row)
    await logbook.append(sessionId, rows)
    this.agents.settle(pending)

    // 6. The cache's lifetime, as far as the transcript shows it. Until a
    // 1-hour write is seen it stays 5 minutes, so a cold cache never shows warm.
    const known = priced.filter(step => step.isInTranscript && step.tokens.cacheCreationTokens > 0)

    if (known.length > 0 && this.lastRequestAt !== undefined) {
      const ttlMs = known.some(step => step.cacheWrite1hTokens > 0) ? ONE_HOUR : FIVE_MINUTES
      const sentAt = this.lastRequestAt
      // A keep-warm request since then has moved the clock on already.
      await ports.state.cache.set(cache =>
        (cache.extends ?? 0) > 0 ? { ...cache, ttlMs, isTtlKnown: true } : { ...cache, ttlMs, isTtlKnown: true, expiresAt: sentAt + ttlMs },
      )
    }

    // 7. Once a session, where a pause cost a rewrite and keep-warm is off
    // and not declined: say what it cost and how to avoid it.
    const first = priced[0]

    if (
      !this.hasHinted &&
      this.config.keepWarm === 0 &&
      first !== undefined &&
      first.isCold &&
      turn.idleBeforeMs !== undefined &&
      turn.idleBeforeMs > (await ports.state.cache.get()).ttlMs &&
      (await ports.state.offer.get()) === 'open'
    ) {
      this.hasHinted = true
      ports.toast(
        `The cache went cold while you were away: this prompt sent ${tokensShort(first.cacheLost)} tokens again. ` +
          `/token-anatomy keepwarm on renews it up to ${KEEP_WARM_ON} times after each prompt.`,
      )
    }

    // 8. A snapshot of the context window now and then.
    if (promptNo === 1 || promptNo % 10 === 0 || this.hasCompacted) {
      this.hasCompacted = false
      await this.snapshot(promptNo)
    }

    // 9. Once a session, where no band can say it: a new chat is likely cheaper, or the context long.
    if (!this.hasSuggested && !(await ports.session.hasBand()) && (await ports.session.isAttended())) {
      const advice = adviceFor(await this.facts(await ports.now()))

      if (advice?.isSuggested === true) {
        this.hasSuggested = true
        ports.toast(adviceNotice(advice))
      }
    }
  }

  /** What the advice rests on, as the session stands. */
  private async facts(now: number): Promise<Parameters<typeof adviceFor>[0]> {
    if (this.context === undefined) {
      throw new Error('the session has not started')
    }

    const { state } = this.context.ports

    return {
      rows: await state.rows.get(),
      preloaded: await state.preloaded.get(),
      cache: await state.cache.get(),
      handoff: await state.handoff.get(),
      promptNo: await state.promptNo.get(),
      now,
      profile: this.learned,
      keepWarm: this.config.keepWarm,
    }
  }

  /**
   * Writes a handoff just before the cache lapses for good, once after each
   * prompt, and only when a new chat would clearly be the cheaper way back.
   */
  private async autoHandoff(now: number, cache: CacheClock): Promise<void> {
    if (this.context === undefined || !this.config.autoHandoff) {
      return
    }

    const facts = await this.facts(now)

    if (this.autoHandoffFor === facts.promptNo || isFresh(facts.handoff, facts.promptNo)) {
      return
    }

    this.autoHandoffFor = facts.promptNo

    if (isHandoffWorthIt({ ...facts, cache })) {
      await this.writeHandoff(true)
    }
  }

  /**
   * The handoff prompt for a new chat: the saved one while no prompt has
   * been answered since, else one request over the conversation writes it.
   */
  async handoff(): Promise<HandoffResult> {
    if (this.context === undefined) {
      return { isWritten: false, reason: 'the session is still starting' }
    }

    if (this.isWarming) {
      return { isWritten: false, reason: 'one is being written already' }
    }

    this.isWarming = true

    try {
      return await this.writeHandoff(false)
    } finally {
      this.isWarming = false
    }
  }

  private async writeHandoff(isAuto: boolean): Promise<HandoffResult> {
    if (this.context === undefined) {
      return { isWritten: false, reason: 'the session is still starting' }
    }

    const { ports, logbook } = this.context
    const promptNo = await ports.state.promptNo.get()
    const saved = await ports.state.handoff.get()

    if (isFresh(saved, promptNo)) {
      const text = await ports.fs.readText(saved.path).catch(() => '')

      if (text !== '') {
        return { isWritten: true, path: saved.path, text, tokens: saved.tokens, costUsd: 0, isReused: true }
      }
    }

    const cache = await ports.state.cache.get()
    const sentAt = await ports.now()
    const result = await ports.fork(HANDOFF_PROMPT)
    const tokens = 'usage' in result ? tokensOf(result.usage) : noTokens()
    const model = await ports.session.model()
    const costUsd = total(costParts(tokens, model))
    const text = result.isAnswered ? result.text.trim() : ''
    this.handoffUsd += costUsd

    // It read what was cached, which renews it. (What it had to write again
    // does not last, so a request that missed leaves the clock alone.)
    if (warmOutcome(cache.cachedTokens, tokens) === 'extended') {
      await ports.state.cache.set(current => (current.expiresAt === cache.expiresAt ? readClock(current, sentAt) : current))
    }

    const sessionId = await ports.session.id()

    if (contextOf(tokens) > 0) {
      const row = buildHandoffRow({ at: iso(sentAt), promptNo, model, isAuto, handoffTokens: textTokens(text), tokens, costUsd })
      void logbook.enqueue('write a handoff request', () => logbook.append(sessionId, [row]))
    }

    if (!result.isAnswered || text === '') {
      return {
        isWritten: false,
        reason: result.isAnswered ? failureText('empty-reply') : failureText(result.reason, 'status' in result ? result.status : undefined),
      }
    }

    const path = handoffPath(logbook.dir, sessionId)
    await ports.fs.write(path, `${text}\n`)
    await ports.state.handoff.set(() => ({ promptNo, path, tokens: textTokens(text), at: sentAt, isAuto }))

    return { isWritten: true, path, text, tokens: textTokens(text), costUsd, isReused: false }
  }

  private async snapshot(promptNo: number): Promise<void> {
    if (this.context === undefined) {
      return
    }

    const { ports, logbook } = this.context
    const usage = await ports.session.breakdown()
    const preloaded = preloadedOf(usage)

    if (preloaded !== null) {
      await ports.state.preloaded.set(() => preloaded)
    }

    const row = buildContextRow(iso(await ports.now()), promptNo, usage)

    if (row !== undefined) {
      await logbook.append(await ports.session.id(), [row])
    }
  }

  /** At each stop: note the session's title once it has one or changes it. */
  stopped(): void {
    if (this.context === undefined) {
      return
    }

    const { ports, host, logbook } = this.context
    void logbook.enqueue('note the title', async () => {
      const path = await ports.state.transcriptPath.get()

      if (path === null) {
        return
      }

      const title = await readTitle(ports, host, path)
      const sessionId = await ports.session.id()
      const titles = stringRecord(await ports.store.get('titles'))

      if (title === undefined || titles[sessionId] === title) {
        return
      }

      titles[sessionId] = title
      await ports.store.set('titles', titles)
      logbook.setTitles(titles)
      await logbook.append(sessionId, [{ kind: 'session', at: iso(await ports.now()), title }])
    })
  }

  /** /clear starts a new session: the band and the counters start over. */
  async cleared(): Promise<void> {
    this.turn = undefined
    this.agents.clear()
    this.lastRequestEndAt = undefined
    this.lastRequestAt = undefined
    this.warmed = undefined
    this.handoffUsd = 0
    this.autoHandoffFor = undefined
    this.hasCompacted = false
    this.reads.clear()

    if (this.context === undefined) {
      return
    }

    const { ports } = this.context
    await ports.state.rows.set(() => [])
    await ports.state.sessionUsd.set(() => 0)
    await ports.state.promptNo.set(() => 0)
    await ports.state.cache.set(() => initialCache)
    await ports.state.preloaded.set(() => null)
    await ports.state.handoff.set(() => null)
  }

  /** Finds `<id>.jsonl` under `<claudeDir>/projects`, for a session the mod met mid-way. */
  private async locateTranscript(sessionId: string): Promise<string | undefined> {
    if (this.context === undefined) {
      return undefined
    }

    const { ports, host } = this.context
    const projects = `${host.claudeDir}/projects`

    try {
      for (const folder of await ports.fs.list(projects)) {
        const path = `${projects}/${folder.name}/${sessionId}.jsonl`

        if (folder.kind === 'dir' && (await ports.fs.exists(path))) {
          return path
        }
      }
    } catch (error) {
      ports.debug(`token-usage-anatomy: locate the transcript: ${String(error)}`)
    }

    return undefined
  }

  /** Titles for logged sessions that have none yet, read once from their transcripts. */
  private async backfillTitles(): Promise<void> {
    if (this.context === undefined) {
      return
    }

    const { ports, host, logbook } = this.context
    const titles = stringRecord(await ports.store.get('titles'))
    const noTranscript = stringRecord(await ports.store.get('noTranscript'))
    const missing = new Set(
      (await logbook.listSessions())
        .map(entry => entry.id)
        .filter(id => titles[id] === undefined && noTranscript[id] === undefined),
    )

    if (missing.size === 0) {
      return
    }

    const projects = `${host.claudeDir}/projects`
    const found = new Map<string, string>()

    try {
      for (const folder of await ports.fs.list(projects)) {
        if (folder.kind !== 'dir') {
          continue
        }

        for (const file of await ports.fs.list(`${projects}/${folder.name}`)) {
          const id = file.name.replace(/\.jsonl$/, '')

          if (file.kind === 'file' && missing.has(id) && !found.has(id)) {
            found.set(id, `${projects}/${folder.name}/${file.name}`)
          }
        }
      }
    } catch (error) {
      // The listing failed: remember no session as gone.
      ports.debug(`token-usage-anatomy: list the transcripts: ${String(error)}`)

      return
    }

    for (const id of missing) {
      const path = found.get(id)

      if (path === undefined) {
        noTranscript[id] = 'missing'
        continue
      }

      const title = await readTitle(ports, host, path)

      if (title !== undefined) {
        titles[id] = title
      }
    }

    await ports.store.set('titles', titles)
    await ports.store.set('noTranscript', noTranscript)
    logbook.setTitles(titles)
    await logbook.writeIndex()
  }
}
