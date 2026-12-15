// End to end through Claude Code's own hook chain: the engine raises the
// events, the mod's hooks run, and the hooks registered here stand in for
// everything beneath (files, processes, the session).

import { describe, expect, mock, test } from 'claude-code/testing'
import type { MockClock, TestBody } from 'claude-code/testing'
import type { ModelForkResult, On } from 'claude-code'

import { SCHEMA } from '../hooks/logbook'
import { DIGEST_TRANSCRIPT } from './fixtures/digest'
import { base64Of } from './fakes'
import { TRANSCRIPT_LINES } from './fixtures/transcript'

const TRANSCRIPT = '/home/me/.claude/projects/p/session-1.jsonl'
const DIR = '/home/me/.claude/token-usage-anatomy'
/** The test clock's time when a session starts. */
const START = 1_000_000
const LOG = `${DIR}/session-1.jsonl`

/** The usage of the fixture's first response (req_A). */
const USAGE_A = {
  input_tokens: 10,
  cache_creation_input_tokens: 2_000,
  cache_read_input_tokens: 5_000,
  output_tokens: 300,
  model: 'claude-opus-5-5',
}

/** What the model writes when asked for a handoff: 400 characters, about 100 tokens. */
const HANDOFF = `${'Carry on documenting the log fields. '.repeat(11).slice(0, 399)}.`

const lines = (from: number, to: number): string => TRANSCRIPT_LINES.slice(from, to).join('\n') + '\n'
const bytes = (text: string): number => new TextEncoder().encode(text).length

type World = {
  files: Map<string, string>
  engineUsd: number
  /** Makes every file and process call fail. */
  isBroken: boolean
  /** What the mod wrote to the debug log. */
  logs: string[]
  /** Each model request's usage in turn; USAGE_A once they run out. */
  usages: Array<typeof USAGE_A>
  clock: MockClock
  /** What the mod keeps between sessions. */
  store: Map<string, unknown>
  /** The session's model, as /model shows it. */
  model: string
  /** The surfaces the session draws on: none, as in a `-p` run, unless a test names some. */
  surfaces: string[]
  /** How many keep-warm requests the mod sent, and what each is answered. */
  forks: number
  forkResult: ModelForkResult
  /** How many handoff requests it sent, and what each is answered. */
  handoffs: number
  handoffResult: ModelForkResult
  /** What it put on the clipboard, and the notices it showed. */
  copies: string[]
  toasts: string[]
  /** The context window as the status line counts it, and what was loaded before the first prompt. */
  contextTokens: number
  preloadedTokens: number
  /** The file listing shows folders too. */
  listsFolders: boolean
}

/**
 * The stand-in's file names. On Windows the test kit hands file events a
 * native path (`D:\home\me\…` for `/home/me/…`), so both are keyed alike.
 */
const fileKey = (path: string): string => path.replace(/\\/g, '/').replace(/^[A-Za-z]:(?=\/)/, '')

function standIn(on: On): World {
  const world: World = {
    files: new Map(),
    engineUsd: 0,
    isBroken: false,
    logs: [],
    usages: [],
    clock: mock.clock(on, { now: START }),
    store: new Map(),
    model: 'claude-opus-5-5',
    surfaces: [],
    forks: 0,
    // Reads all the first request left in the cache, as a renewal in time does.
    forkResult: {
      isAnswered: true,
      text: 'OK',
      usage: { input_tokens: 30, output_tokens: 4, cache_read_input_tokens: 7_000, cache_creation_input_tokens: 0 },
    },
    handoffs: 0,
    handoffResult: {
      isAnswered: true,
      text: HANDOFF,
      usage: { input_tokens: 200, output_tokens: 900, cache_read_input_tokens: 7_000, cache_creation_input_tokens: 0 },
    },
    copies: [],
    toasts: [],
    contextTokens: 7_310,
    preloadedTokens: 0,
    listsFolders: false,
  }
  const fail = (path: string) => {
    throw new Error(`ENOENT: ${path}`)
  }

  mock.env(on, { HOME: '/home/me' })
  // The plugin's own store, kept where a test can read it.
  on('store.get', (_, e) => ({ value: world.store.get(e.key) }))
  on('store.set', (_, e) => {
    world.store.set(e.key, e.value)

    return { value: undefined }
  })

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('classic.Stop', () => ({}))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: { stdout: 'a.txt b.txt' }, text: 'a.txt b.txt' }))
  on('ui.log', (_, e) => {
    world.logs.push(e.text)

    return { value: undefined }
  })
  on('session.id', () => ({ value: 'session-1' }))
  on('session.model', () => ({ value: world.model }))
  on('session.surfaces', () => ({ value: world.surfaces as Array<'terminal'> }))
  on('model.fork', (_, e) => {
    if (e.prompt.includes('handoff prompt')) {
      world.handoffs += 1

      return { value: world.handoffResult }
    }

    world.forks += 1

    return { value: world.forkResult }
  })
  on('ui.copy', (_, e) => {
    world.copies.push(e.text)

    return { value: { isCopied: true } }
  })
  on('ui.toast', (_, e) => {
    world.toasts.push(e.text)

    return { value: undefined }
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        tokens: world.contextTokens,
        window: 1_000_000,
        // What /context would break the window into, once a test says what was preloaded.
        ...(world.preloadedTokens === 0
          ? {}
          : {
              breakdown: {
                model: world.model,
                totalTokens: world.contextTokens,
                maxTokens: 1_000_000,
                categories: [
                  { name: 'System prompt', tokens: world.preloadedTokens, kind: 'used' },
                  { name: 'Messages', tokens: world.contextTokens - world.preloadedTokens, kind: 'used' },
                ],
              } as never,
            }),
      },
      rateLimits: [],
      cost: { usd: world.engineUsd },
    },
  }))
  on('agent.list', () => ({ value: [] }))

  on('fs.stat', (_, e) => {
    const text = world.isBroken ? undefined : world.files.get(fileKey(e.path))

    return text === undefined ? fail(fileKey(e.path)) : { value: { kind: 'file', size: bytes(text), mtimeMs: 1, isLink: false } }
  })
  on('fs.read', (_, e) => {
    const text = world.isBroken ? undefined : world.files.get(fileKey(e.path))

    return text === undefined ? fail(fileKey(e.path)) : { value: e.as === 'bytes' ? { base64: base64Of(text) } : text }
  })
  on('fs.write', (_, e) => {
    if (world.isBroken) {
      fail(fileKey(e.path))
    }

    world.files.set(fileKey(e.path), e.text)

    return { value: undefined }
  })
  on('fs.exists', (_, e) => ({ value: world.files.has(fileKey(e.path)) }))
  on('fs.list', (_, e) => {
    const folder = `${fileKey(e.path)}/`
    const inside = [...world.files.keys()].filter(path => path.startsWith(folder)).map(path => path.slice(folder.length))
    const names = inside.filter(name => !name.includes('/'))
    // Folders only where a test asks for them (the transcripts' projects folder).
    const folders = world.listsFolders ? [...new Set(inside.filter(name => name.includes('/')).map(name => name.split('/')[0] ?? ''))] : []

    return names.length + folders.length === 0
      ? fail(fileKey(e.path))
      : {
          value: [
            ...names.map(name => ({
              name,
              kind: 'file' as const,
              size: bytes(world.files.get(`${folder}${name}`) ?? ''),
              mtimeMs: 1,
              isLink: false,
            })),
            ...folders.map(name => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 1, isLink: false })),
          ],
        }
  })
  on('process.run', (_, e) => {
    // The helper's command and file follow its script, whichever shell runs it.
    const at = e.argv.findIndex(arg => arg === 'append' || arg === 'assistant' || arg === 'titles')
    const command = at < 0 ? '' : e.argv[at]
    const path = fileKey(at < 0 ? '' : (e.argv[at + 1] ?? ''))

    if (world.isBroken || command !== 'append') {
      throw new Error('cannot run')
    }

    world.files.set(path, (world.files.get(path) ?? '') + (e.init?.stdin ?? ''))

    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  // One model request: some thinking, an answer, then its usage.
  on('turn.step', async function* (_, e) {
    yield { kind: 'thinking', index: 0, text: 'Let me look.', ref: 1 }
    yield { kind: 'text', index: 1, text: 'Here is why.', ref: 2 }

    return { turnId: e.turnId, index: e.index, answer: 'Here is why.', toolUses: [], stopReason: 'end_turn', usage: world.usages.shift() ?? USAGE_A }
  })

  return world
}

// The test runner has timers; the hooks environment's types do not declare them.
declare const setTimeout: (callback: () => void, ms: number) => unknown

/** Lets the work the mod queued after a hook returned run, up to `ms` (about two seconds). */
async function until(done: () => boolean, ms = 2_000): Promise<void> {
  for (let i = 0; i < ms / 10 && !done(); i += 1) {
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
}

/** Reads a stream to its end and answers its return value: the response. */
async function drain<C, R>(stream: AsyncGenerator<C, R>): Promise<R> {
  let item = await stream.next()

  while (item.done !== true) {
    item = await stream.next()
  }

  return item.value
}

const rowsOf = (world: World, path = LOG): Array<Record<string, unknown>> =>
  (world.files.get(path) ?? '')
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as Record<string, unknown>)

const promptRows = (world: World) => rowsOf(world).filter(row => row.kind === 'prompt')

describe('a prompt, end to end', () => {
  test('becomes one priced row, enriched from the transcript', async ($, on) => {
    const world = standIn(on)
    world.files.set(TRANSCRIPT, lines(0, 2))
    // The band's bars, as the mod writes them.
    const bars: unknown[] = []
    on('state.set', ($, e, next) => {
      if (e.plugin === 'token-usage-anatomy' && e.key === 'rows') {
        bars.push(e.value)
      }

      return next(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
    await $.classic.SessionStart({ source: 'startup', transcript_path: TRANSCRIPT })
    await $.turn.start({ turnId: 't1', text: 'Explain the log fields' })

    // The request runs, and Claude Code writes its response to the transcript.
    await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
    world.files.set(TRANSCRIPT, lines(0, 4))
    await $.tool.call({ tool: 'Bash', command: 'ls' })

    world.engineUsd = 0.03
    await $.turn.complete({
      turnId: 't1',
      reason: 'answer',
      answer: 'Here is why.',
      durationMs: 1_200,
      isAborted: false,
      usage: USAGE_A,
    })
    await until(() => promptRows(world).length > 0)

    const [row] = promptRows(world)
    expect(row).toMatchObject({
      schema: SCHEMA,
      kind: 'prompt',
      promptNo: 1,
      requests: 1,
      inputTokens: 10,
      cacheReadTokens: 5_000,
      cacheCreationTokens: 2_000,
      cacheWrite1hTokens: 2_000,
      cacheWrite5mTokens: 0,
      outputTokens: 300,
      // Reported by the API in the transcript, not estimated.
      reasoningTokens: 120,
      reasoningMethod: 'reported',
      transcriptRequests: 1,
      tools: { Bash: { calls: 1, resultChars: 11, errors: 0 } },
      // $4 x 10 + $0.20 x 5,000 + $8 x 2,000 + $20 x 300 per million tokens.
      estCostUsd: 0.02304,
      // The engine counted $0.03: the gap is shown, not hidden.
      unattributedUsd: 0.00696,
      overUsd: 0,
      contextAfterTokens: 7_310,
    })
    // The bar knows how many requests made it and the context they left.
    expect(JSON.stringify(bars.at(-1))).toContain('"requests":1,"context":{"tokens":7310,"window":1000000}')

    // Prompt text is on by default, so the viewer can label the prompt.
    expect(row).toMatchObject({ label: 'Explain the log fields', prompt: 'Explain the log fields' })

    // The viewer copy and the index are written beside the log.
    expect(world.files.get(`${DIR}/data/session-1.js`)?.startsWith('(window.TUA_DATA')).toBe(true)
    expect(world.files.has(`${DIR}/usage-index.js`)).toBe(true)
  })

  test('a turn with no usage gets no row and no number', async ($, on) => {
    const world = standIn(on)
    world.files.set(TRANSCRIPT, lines(0, 2))

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
    await $.turn.start({ turnId: 't1', text: '/help' })
    await $.turn.complete({ turnId: 't1', reason: 'aborted', answer: '', durationMs: 5, isAborted: true })
    // Nothing should happen: give anything queued a moment, well inside the test's time limit.
    await until(() => false, 500)

    expect(promptRows(world)).toEqual([])
  })
})

describe('options', () => {
  test(
    'prompt text and request rows when turned on, escaped in the viewer copy',
    { options: { includePromptText: true, recordRequests: true } },
    async ($, on) => {
      const world = standIn(on)
      world.files.set(TRANSCRIPT, lines(0, 2))
      const hostile = 'Why does </script><!-- break\u2028pages?'

      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
      await $.classic.SessionStart({ source: 'startup', transcript_path: TRANSCRIPT })
      await $.turn.start({ turnId: 't1', text: hostile })
      await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
      world.files.set(TRANSCRIPT, lines(0, 4))
      await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
      await until(() => promptRows(world).length > 0)

      const rows = rowsOf(world)
      expect(rows.map(row => row.kind)).toEqual(['request', 'prompt'])
      expect(rows[1]).toMatchObject({ prompt: hostile, label: 'Why does </script><!-- break pages?' })

      const copy = world.files.get(`${DIR}/data/session-1.js`) ?? ''
      expect(copy.includes('</script>')).toBe(false)
      expect(copy.includes('\u2028')).toBe(false)
    },
  )

  test('no prompt text when turned off', { options: { includePromptText: false } }, async ($, on) => {
    const world = standIn(on)
    world.files.set(TRANSCRIPT, lines(0, 2))

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
    await $.classic.SessionStart({ source: 'startup', transcript_path: TRANSCRIPT })
    await $.turn.start({ turnId: 't1', text: 'A secret plan' })
    await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
    world.files.set(TRANSCRIPT, lines(0, 4))
    await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await until(() => promptRows(world).length > 0)

    const [row] = promptRows(world)
    expect(row?.label).toBeUndefined()
    expect(row?.prompt).toBeUndefined()
    expect(world.files.get(`${DIR}/data/session-1.js`)?.includes('secret')).toBe(false)
  })
})

describe('cache misses', () => {
  test('a request that reads less than the one before cached is a miss', async ($, on) => {
    const world = standIn(on)
    const bars: Array<{ n: number; cacheLost?: number }> = []
    on('state.set', ($, e, next) => {
      if (e.plugin === 'token-usage-anatomy' && e.key === 'rows') {
        // Shaped state: the bars sit under the shape's tag.
        bars.splice(0, bars.length, ...(e.value as { value: typeof bars }).value)
      }

      return next(e)
    })
    // 1: 7,000 cached. 2: reads all of it and adds 500. 3: reads only the
    // system prompt's 1,000 and writes the rest again, as after a long pause.
    world.usages = [
      USAGE_A,
      { ...USAGE_A, cache_read_input_tokens: 7_000, cache_creation_input_tokens: 500 },
      { ...USAGE_A, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 6_800 },
    ]

    // No transcript: the hooks' usage is priced as is, with no wait for it.
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })

    for (const turnId of ['t1', 't2', 't3']) {
      await $.turn.start({ turnId, text: 'next' })
      await drain($.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
      await $.turn.complete({ turnId, reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    }

    await until(() => promptRows(world).length === 3)

    expect(promptRows(world).map(row => [row.cacheMissRequests, row.cacheLostTokens])).toEqual([
      [0, 0],
      [0, 0],
      [1, 6_500],
    ])
    expect(bars.map(bar => bar.cacheLost)).toEqual([undefined, undefined, 6_500])
  })
})

/**
 * For a test that lets hours of the countdown's one-second ticks go by: more
 * than the 5 seconds a test gets otherwise, which a slow machine runs out of.
 */
const LONG = { timeoutMs: 30_000 }

/** The clock an hour at a time: an advance resolves at most 10,000 waits, and the countdown ticks every second. */
async function hours(world: World, count: number): Promise<void> {
  for (let hour = 0; hour < count; hour += 1) {
    await world.clock.advance(3_600_000)
  }
}

describe('keeping the cache warm', () => {
  const HOUR = 3_600_000
  /** The setting turned on, as the offer or /token-anatomy keepwarm on leaves it. */
  const ON = { options: { keepWarm: 2 }, ...LONG }
  const keepWarmRows = (world: World) => rowsOf(world).filter(row => row.kind === 'keepwarm')

  /** One answered prompt whose transcript shows a 1-hour cache write: 7,000 tokens cached. */
  async function firstPrompt($: Parameters<TestBody>[0], on: On, world: World): Promise<void> {
    world.surfaces = ['terminal']
    world.files.set(TRANSCRIPT, lines(0, 2))
    // The clock that counts the cache down starts once the command is registered.
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.classic.SessionStart({ source: 'startup', transcript_path: TRANSCRIPT })
    await $.turn.start({ turnId: 't1', text: 'Explain the log fields' })
    await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
    world.files.set(TRANSCRIPT, lines(0, 4))
    await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await until(() => promptRows(world).length === 1)
  }

  test('renewed just before it lapses, twice, then left to go cold', ON, async ($, on) => {
    const world = standIn(on)
    await firstPrompt($, on, world)

    // Nothing while the cache has more than a minute left.
    await world.clock.advance(HOUR - 90_000)
    expect(world.forks).toBe(0)

    await world.clock.advance(60_000)
    await until(() => keepWarmRows(world).length === 1)
    expect(world.forks).toBe(1)
    expect(keepWarmRows(world)[0]).toMatchObject({
      outcome: 'extended',
      extend: 1,
      limit: 2,
      ttlMs: HOUR,
      cacheReadTokens: 7_000,
      model: 'claude-opus-5-5',
      promptNo: 1,
    })

    // A second hour, a second request; after the third hour, none.
    await world.clock.advance(HOUR)
    expect(world.forks).toBe(2)
    await world.clock.advance(2 * HOUR)
    expect(world.forks).toBe(2)
  })

  test('the prompt after a renewal reads the cache, and its row says what was kept', ON, async ($, on) => {
    const world = standIn(on)
    const bars: Array<{ n: number; cacheKept?: number }> = []
    on('state.set', ($, e, next) => {
      if (e.plugin === 'token-usage-anatomy' && e.key === 'rows') {
        bars.splice(0, bars.length, ...(e.value as { value: typeof bars }).value)
      }

      return next(e)
    })
    await firstPrompt($, on, world)
    await world.clock.advance(HOUR + 10 * 60_000)
    expect(world.forks).toBe(1)

    // Seventy minutes after the first prompt: cold without the renewal.
    world.usages = [{ ...USAGE_A, cache_read_input_tokens: 7_000, cache_creation_input_tokens: 500 }]
    world.engineUsd = 1
    await $.turn.start({ turnId: 't2', text: 'next' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
    await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    // The transcript holds no second response: the mod stops waiting for it.
    await world.clock.advance(2_000)
    await until(() => promptRows(world).length === 2)

    expect(promptRows(world)[1]).toMatchObject({
      cacheMissRequests: 0,
      cacheKeptTokens: 7_000,
      keepWarmRequests: 1,
      keepWarmCacheReadTokens: 7_000,
    })
    expect(bars.map(bar => bar.cacheKept)).toEqual([undefined, 7_000])

    // The person is back: the count starts over.
    await world.clock.advance(HOUR)
    expect(world.forks).toBe(2)
  })

  test('never while a turn runs', ON, async ($, on) => {
    const world = standIn(on)
    await firstPrompt($, on, world)
    await $.turn.start({ turnId: 't2', text: 'a long job' })
    await world.clock.advance(HOUR)

    expect(world.forks).toBe(0)
  })

  test('never where nobody is looking, or after /model', ON, async ($, on) => {
    const world = standIn(on)
    await firstPrompt($, on, world)
    world.surfaces = []
    await world.clock.advance(HOUR - 30_000)
    expect(world.forks).toBe(0)

    world.surfaces = ['terminal']
    world.model = 'claude-sonnet-5-5'
    await world.clock.advance(60_000)
    expect(world.forks).toBe(0)
  })

  test('a renewal that comes too late is the last', ON, async ($, on) => {
    const world = standIn(on)
    await firstPrompt($, on, world)
    // It read only the system prompt and wrote the rest again.
    world.forkResult = {
      isAnswered: true,
      text: 'OK',
      usage: { input_tokens: 30, output_tokens: 4, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 6_000 },
    }
    await world.clock.advance(HOUR)
    await until(() => keepWarmRows(world).length === 1)
    await world.clock.advance(2 * HOUR)

    expect(world.forks).toBe(1)
    expect(keepWarmRows(world)[0]).toMatchObject({ outcome: 'missed', cacheCreationTokens: 6_000 })
  })

  test('a request that fails is counted, so it is not sent over and over', ON, async ($, on) => {
    const world = standIn(on)
    await firstPrompt($, on, world)
    world.forkResult = { isAnswered: false, reason: 'nothing-to-fork' }
    await world.clock.advance(2 * HOUR)

    expect(world.forks).toBe(2)
    expect(keepWarmRows(world).map(row => [row.outcome, row.reason])).toEqual([
      ['failed', 'nothing-to-fork'],
      ['failed', 'nothing-to-fork'],
    ])
  })

  /** The setting's row in /config, and every change made to it. */
  function settingRow(on: On): Array<{ key: string; value: unknown }> {
    const changes: Array<{ key: string; value: unknown }> = []
    on('config.list', () => ({
      value: [
        {
          key: 'token-usage-anatomy.keepWarm',
          label: 'Keep the cache warm',
          kind: 'number' as const,
          value: 0,
          provider: { plugin: 'token-usage-anatomy', tier: 'user' as const },
          isLocked: false,
        },
      ],
    }))
    on('config.set', (_, e) => {
      changes.push({ key: e.key, value: e.value })

      return { value: e.value }
    })

    return changes
  }

  const BAND = {
    plugin: 'token-usage-anatomy',
    component: 'AbovePrompt',
    requestId: 'band',
    surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 24, bodyColumns: 80, scroll: { offset: 0, bodyRows: 24 }, view: {} },
  } as const
  const OFFER = { type: 'Text', text: /Keep the cache warm while you are away\?/ } as const

  test('off until turned on: nothing is sent, and the band offers it', LONG, async ($, on) => {
    const world = standIn(on)
    const changes = settingRow(on)
    await firstPrompt($, on, world)
    await world.clock.advance(2 * HOUR)
    expect(world.forks).toBe(0)

    const ui = await $.ui.mount(BAND)
    expect(await ui.find(OFFER)).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /renewed/ })).toBeUndefined()

    // Turn on: the setting changes as in /config, and the offer is gone.
    await ui.press({ key: 'keepwarm-on' })
    expect(changes).toEqual([{ key: 'token-usage-anatomy.keepWarm', value: 2 }])
    expect(await ui.find(OFFER)).toBeUndefined()
    await ui.unmount()

    // From the next prompt on the cache is renewed.
    await $.turn.start({ turnId: 't2', text: 'next' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
    await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await world.clock.advance(HOUR)
    expect(world.forks).toBe(1)
  })

  test('where /config lists no row for the setting, the choice is kept in the store for every later session', LONG, async ($, on) => {
    const world = standIn(on)
    await firstPrompt($, on, world)
    const run = (args: string) =>
      $.command.run({ command: 'token-anatomy', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

    expect((await run('keepwarm on')).text).toMatch(/^Keep-warm is on: the prompt cache is renewed up to 2 times/)
    expect(world.store.get('keepWarm')).toBe(2)

    // This session renews from its next prompt on.
    await $.turn.start({ turnId: 't2', text: 'next' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
    await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await world.clock.advance(HOUR)
    expect(world.forks).toBe(1)

    expect((await run('keepwarm off')).text).toMatch(/^Keep-warm is off/)
    expect(world.store.get('keepWarm')).toBe(0)
    expect(world.store.get('keepWarmOfferAt')).toBe(world.clock.now())
  })

  test('a session that starts with the choice in the store has it on', LONG, async ($, on) => {
    const world = standIn(on)
    world.store.set('keepWarm', 2)
    await firstPrompt($, on, world)
    await world.clock.advance(HOUR)

    expect(world.forks).toBe(1)
  })

  test('a no to the offer is kept, and nothing is sent', LONG, async ($, on) => {
    const world = standIn(on)
    const changes = settingRow(on)
    await firstPrompt($, on, world)

    const ui = await $.ui.mount(BAND)
    await ui.press({ key: 'keepwarm-no' })
    expect(await ui.find(OFFER)).toBeUndefined()
    expect(world.store.get('keepWarmOfferAt')).toBe(world.clock.now())
    await ui.unmount()
    await world.clock.advance(2 * HOUR)

    expect(changes).toEqual([])
    expect(world.forks).toBe(0)
  })

  test('a day after a no, the offer is made again, in a session that is still open too', LONG, async ($, on) => {
    const world = standIn(on)
    // The no was 23 hours before this session started.
    world.store.set('keepWarmOfferAt', START - 23 * HOUR)
    await firstPrompt($, on, world)

    // The band is drawn again for each look: mounted, every tick of the hour would redraw it.
    const isOffered = async (): Promise<boolean> => {
      const ui = await $.ui.mount(BAND)
      const offer = await ui.find(OFFER)
      await ui.unmount()

      return offer !== undefined
    }

    expect(await isOffered()).toBe(false)
    await world.clock.advance(HOUR - 60_000)
    expect(await isOffered()).toBe(false)
    await world.clock.advance(60_000)
    expect(await isOffered()).toBe(true)

    // Another no, another day.
    const ui = await $.ui.mount(BAND)
    await ui.press({ key: 'keepwarm-no' })
    expect(await ui.find(OFFER)).toBeUndefined()
    expect(world.store.get('keepWarmOfferAt')).toBe(START + HOUR)
    await ui.unmount()
    expect(world.forks).toBe(0)
  })

  test('a session that starts more than a day after a no offers it again', LONG, async ($, on) => {
    const world = standIn(on)
    world.store.set('keepWarmOfferAt', START - 25 * HOUR)
    await firstPrompt($, on, world)

    const ui = await $.ui.mount(BAND)
    expect(await ui.find(OFFER)).toBeDefined()
    await ui.unmount()
  })

  test('a switch on the viewer page turns it on in an open session, and the page is told', LONG, async ($, on) => {
    const world = standIn(on)
    await firstPrompt($, on, world)
    await until(() => world.files.has(`${DIR}/settings.js`))
    expect(world.files.get(`${DIR}/settings.js`)).toContain('\\"keepWarm\\":0,\\"autoHandoff\\":false')

    // The page writes what was asked; the session looks every few seconds.
    world.files.set(`${DIR}/settings-request.json`, '{"keepWarm":{"value":2,"at":1700000000000},"autoHandoff":{"value":true,"at":1700000000500}}')
    await world.clock.advance(6_000)
    await until(() => world.files.get(`${DIR}/settings.js`)?.includes('\\"keepWarm\\":2,\\"autoHandoff\\":true') === true)

    expect(world.store.get('keepWarm')).toBe(2)
    expect(world.store.get('autoHandoff')).toBe(true)
    expect(world.store.get('settingsRequestAt')).toBe(1_700_000_000_500)
    expect(world.toasts).toEqual(['Keep-warm turned on from the viewer page.', 'Automatic handoff turned on from the viewer page.'])

    // Taken once: the file stays, and nothing more is said.
    await world.clock.advance(12_000)
    expect(world.toasts.length).toBe(2)

    // From the next prompt on the cache is renewed.
    await $.turn.start({ turnId: 't2', text: 'next' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
    await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await world.clock.advance(HOUR)
    expect(world.forks).toBe(1)
  })

  test('a request an earlier session took is not taken again', LONG, async ($, on) => {
    const world = standIn(on)
    // Turned on from the page, then off again by command: the file is still there.
    world.store.set('settingsRequestAt', 1_700_000_000_000)
    world.store.set('keepWarm', 0)
    world.files.set(`${DIR}/settings-request.json`, '{"keepWarm":{"value":2,"at":1700000000000}}')
    await firstPrompt($, on, world)
    await world.clock.advance(6_000)

    expect(world.store.get('keepWarm')).toBe(0)
    expect(world.toasts).toEqual([])
    await world.clock.advance(HOUR)
    expect(world.forks).toBe(0)
  })

  test('/token-anatomy keepwarm says where it stands and changes the setting', async ($, on) => {
    const world = standIn(on)
    const changes = settingRow(on)
    await firstPrompt($, on, world)
    const run = (args: string) =>
      $.command.run({ command: 'token-anatomy', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

    expect((await run('keepwarm')).text).toMatch(/^Keep-warm is off\. \/token-anatomy keepwarm on renews the prompt cache up to 2 times/)
    expect((await run('keepwarm on')).text).toMatch(/^Keep-warm is on: the prompt cache is renewed up to 2 times/)
    expect((await run('keepwarm 99')).text).toMatch(/up to 12 times/)
    expect((await run('keepwarm 1')).text).toMatch(/up to 1 time /)
    expect((await run('keepwarm off')).text).toMatch(/^Keep-warm is off/)
    expect((await run('keepwarm maybe')).text).toMatch(/^Usage: /)
    expect(changes.map(change => change.value)).toEqual([2, 12, 1, 0])
    // The setting holds the choice: the store keeps only the answer to the offer.
    expect(world.store.get('keepWarm')).toBeNull()
    expect(world.store.get('keepWarmOfferAt')).toBe(world.clock.now())
  })

  test('off, a pause that cost a rewrite is said once, with the way to avoid it', LONG, async ($, on) => {
    const world = standIn(on)
    const toasts = world.toasts
    await firstPrompt($, on, world)
    await world.clock.advance(HOUR + 60_000)

    // Back after the hour: only the system prompt's 1,000 tokens are still cached.
    for (const turnId of ['t2', 't3']) {
      world.usages = [{ ...USAGE_A, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 6_800 }]
      await $.turn.start({ turnId, text: 'next' })
      await drain($.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
      await $.turn.complete({ turnId, reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
      await world.clock.advance(2_000)
      await until(() => promptRows(world).length === (turnId === 't2' ? 2 : 3))
      await world.clock.advance(HOUR + 60_000)
    }

    expect(world.forks).toBe(0)
    expect(toasts).toEqual([
      'The cache went cold while you were away: this prompt sent 6k tokens again. /token-anatomy keepwarm on renews it up to 2 times after each prompt.',
    ])
  })
})

describe('a handoff prompt for a new chat', () => {
  const HOUR = 3_600_000
  const HANDOFF_FILE = `${DIR}/handoffs/session-1.md`
  const handoffRows = (world: World) => rowsOf(world).filter(row => row.kind === 'handoff')
  const run = ($: Parameters<TestBody>[0], args: string) =>
    $.command.run({ command: 'token-anatomy', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  const BAND = {
    plugin: 'token-usage-anatomy',
    component: 'AbovePrompt',
    requestId: 'band',
    surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 30, bodyColumns: 100, scroll: { offset: 0, bodyRows: 30 }, view: {} },
  } as const

  /**
   * One answered prompt of four requests in a session of 200k tokens, 20k
   * of them loaded before the first prompt.
   */
  async function longSession(
    $: Parameters<TestBody>[0],
    on: On,
    world: World,
    surface: 'terminal' | 'vscode' = 'terminal',
    contextTokens = 200_000,
  ): Promise<void> {
    world.surfaces = [surface]
    world.contextTokens = contextTokens
    world.preloadedTokens = 20_000
    world.files.set(TRANSCRIPT, lines(0, 2))
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    await $.session.start({ cwd: '/', surface, isInteractive: true })
    await $.classic.SessionStart({ source: 'startup', transcript_path: TRANSCRIPT })
    await $.turn.start({ turnId: 't1', text: 'Explain the log fields' })

    for (const index of [0, 1, 2, 3]) {
      await drain($.turn.step({ turnId: 't1', index, model: 'claude-opus-5-5', messageCount: 1 + 2 * index }))
    }

    world.files.set(TRANSCRIPT, lines(0, 4))
    await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    // The transcript holds one of the four responses: the mod stops waiting for the rest.
    await world.clock.advance(2_000)
    await until(() => promptRows(world).length === 1 && rowsOf(world).some(row => row.kind === 'context' && row.promptNo === 1))
  }

  test('/token-anatomy handoff writes it with one request, saves it, copies it and says so', async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)

    // The command answers at once; the request runs behind it.
    expect((await run($, 'handoff')).text).toBe(
      `Writing a handoff prompt from this conversation, with one model request. A notice says when it is on the clipboard; it is saved at ${HANDOFF_FILE}`,
    )
    await until(() => world.toasts.length === 1)

    expect(world.handoffs).toBe(1)
    expect(world.files.get(HANDOFF_FILE)).toBe(`${HANDOFF}\n`)
    expect(world.copies).toEqual([HANDOFF])
    expect(world.toasts[0]).toMatch(
      /^Handoff prompt written \(about 100 tokens, \$0\.02\d at API list prices\)\. It is on the clipboard: start a new chat and paste it\. Saved at /,
    )
    await until(() => handoffRows(world).length === 1)
    expect(handoffRows(world)[0]).toMatchObject({ isAuto: false, promptNo: 1, handoffTokens: 100, cacheReadTokens: 7_000, outputTokens: 900 })
    // The log says what the request took, never what the prompt says.
    expect(JSON.stringify(handoffRows(world))).not.toContain('Carry on')

    // Asked again before another prompt: the saved one, with no new request.
    expect((await run($, 'handoff')).text).toMatch(/^Handoff prompt ready \(about 100 tokens\)\. It is on the clipboard/)
    expect(world.handoffs).toBe(1)
    expect(world.copies).toHaveLength(2)

    // After another prompt it is stale: its cost is in that prompt's row, and a new one is written.
    world.engineUsd = 1
    await $.turn.start({ turnId: 't2', text: 'next' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
    await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await world.clock.advance(2_000)
    await until(() => promptRows(world).length === 2)
    expect(promptRows(world)[1]?.handoffCostUsd).toBeGreaterThan(0.02)

    await run($, 'handoff')
    await until(() => world.handoffs === 2)
    expect(world.handoffs).toBe(2)
  })

  test('a request that brings no text says why, and saves nothing', async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)
    world.handoffResult = { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded' as never, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
    await run($, 'handoff')
    await until(() => world.toasts.length === 1)

    expect(world.toasts).toEqual(['No handoff prompt was written: the request failed (HTTP 529).'])
    expect(world.files.has(HANDOFF_FILE)).toBe(false)
    expect(world.copies).toEqual([])
  })

  test('the band says when a new chat is likely cheaper, with a button that writes the handoff', async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)
    const ui = await $.ui.mount(BAND)

    // 200k re-read by every request here; 20k preloaded and a 1k handoff there.
    expect((await ui.find({ type: 'Text', text: /A new chat is likely cheaper/ }))?.text).toBe(
      'A new chat is likely cheaper, and long contexts lose track of earlier details: every request here re-reads 200k, a new chat starts at about 21k and pays back within 2 prompts. ',
    )
    expect((await ui.find({ key: 'handoff' }))?.props.label).toBe('Write handoff')
    await ui.press({ key: 'handoff' })
    await until(() => world.toasts.length === 1)
    expect(world.handoffs).toBe(1)
    expect(world.copies).toEqual([HANDOFF])

    // Saved: the hint says so, and the button copies it again.
    expect(await ui.find({ type: 'Text', text: /starts at about 20\.1k and pays back within 2 prompts\. Handoff ready\./ })).toBeDefined()
    expect((await ui.find({ key: 'handoff' }))?.props.label).toBe('Copy handoff')
    await ui.unmount()
  })

  test('no hint while the context is small', async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)
    // A second prompt leaves 40k in the window: 20k more than a new chat would hold.
    world.contextTokens = 40_000
    await $.turn.start({ turnId: 't2', text: 'next' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
    await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await world.clock.advance(2_000)
    await until(() => promptRows(world).length === 2)
    const ui = await $.ui.mount(BAND)

    expect(await ui.find({ type: 'Text', text: /New tokens per prompt/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /A new chat is likely cheaper/ })).toBeUndefined()
    await ui.unmount()
  })

  test('with keep-warm on too, it is written after the renewals are used up', { options: { keepWarm: 2, autoHandoff: true }, ...LONG }, async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)

    // Two renewals, then at the third lapse the handoff instead of a third.
    await hours(world, 2)
    expect([world.forks, world.handoffs]).toEqual([2, 0])
    await hours(world, 1)
    await until(() => handoffRows(world).length === 1)
    expect([world.forks, world.handoffs]).toEqual([2, 1])
    expect(handoffRows(world)[0]).toMatchObject({ isAuto: true, promptNo: 1 })
    expect(world.files.get(HANDOFF_FILE)).toBe(`${HANDOFF}\n`)
    // Nobody asked: the clipboard is left alone, and nothing is announced.
    expect(world.copies).toEqual([])
    expect(world.toasts).toEqual([])

    // Its read keeps the cache one more lifetime; after that, nothing more is sent.
    await hours(world, 3)
    expect([world.forks, world.handoffs]).toEqual([2, 1])

    // Back to a cold cache: the band offers the saved handoff.
    const ui = await $.ui.mount(BAND)
    expect((await ui.find({ type: 'Text', text: /^Cache cold/ }))?.text).toBe(
      'Cache cold: your next prompt here writes 200k again. A new chat from the saved handoff starts at about 20.1k. ',
    )
    expect((await ui.find({ key: 'handoff' }))?.props.label).toBe('Copy handoff')
    await ui.unmount()
  })

  test('turned on, it is written just before the cache lapses, and that is the only request', { options: { autoHandoff: true }, ...LONG }, async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)

    // Nothing while the cache has more than a minute left.
    await world.clock.advance(HOUR - 90_000)
    expect([world.forks, world.handoffs]).toEqual([0, 0])
    await world.clock.advance(90_000)
    await until(() => handoffRows(world).length === 1)
    expect(handoffRows(world)[0]).toMatchObject({ isAuto: true, promptNo: 1 })
    expect(world.files.get(HANDOFF_FILE)).toBe(`${HANDOFF}\n`)
    expect(world.copies).toEqual([])

    await hours(world, 3)
    expect([world.forks, world.handoffs]).toEqual([0, 1])
  })

  test('out of the box nothing is ever sent', LONG, async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)
    await hours(world, 3)

    expect([world.forks, world.handoffs]).toEqual([0, 0])
  })

  test('keep-warm alone writes none', { options: { keepWarm: 1 }, ...LONG }, async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)
    await hours(world, 4)

    expect([world.forks, world.handoffs]).toEqual([1, 0])
  })

  test('none is written unasked for a context a new chat would barely shrink', { options: { keepWarm: 1, autoHandoff: true }, ...LONG }, async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world, 'terminal', 40_000)
    await hours(world, 4)

    expect([world.forks, world.handoffs]).toEqual([1, 0])
  })

  test('off, the chart offers it once keep-warm is answered; Turn on keeps the choice and it runs', LONG, async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)
    const ui = await $.ui.mount(BAND)
    const OFFER = { type: 'Text', text: /^Write a handoff prompt for a new chat just before the cache lapses\?/ } as const

    // One offer at a time: keep-warm's first.
    expect(await ui.find({ type: 'Text', text: /Keep the cache warm while you are away\?/ })).toBeDefined()
    expect(await ui.find(OFFER)).toBeUndefined()
    await ui.press({ key: 'keepwarm-no' })
    expect(await ui.find(OFFER)).toBeDefined()

    await ui.press({ key: 'autohandoff-on' })
    expect(await ui.find(OFFER)).toBeUndefined()
    expect(world.store.get('autoHandoff')).toBe(true)
    expect(world.store.get('autoHandoffOfferAt')).toBe(world.clock.now())
    await ui.unmount()

    await hours(world, 1)
    await until(() => handoffRows(world).length === 1)
    expect([world.forks, world.handoffs]).toEqual([0, 1])
  })

  test('a no to that offer is kept, and no offer where a handoff would not pay', LONG, async ($, on) => {
    const world = standIn(on)
    // Keep-warm's offer was answered just before this session.
    world.store.set('keepWarmOfferAt', START)
    await longSession($, on, world)
    const ui = await $.ui.mount(BAND)
    const OFFER = { type: 'Text', text: /^Write a handoff prompt for a new chat just before the cache lapses\?/ } as const

    await ui.press({ key: 'autohandoff-no' })
    expect(await ui.find(OFFER)).toBeUndefined()
    expect(world.store.get('autoHandoffOfferAt')).toBe(world.clock.now())
    expect(world.store.get('autoHandoff')).toBeUndefined()
    await ui.unmount()
    await hours(world, 2)
    expect(world.handoffs).toBe(0)
  })

  test('no offer for a context a new chat would barely shrink', async ($, on) => {
    const world = standIn(on)
    // Keep-warm's offer was answered just before this session.
    world.store.set('keepWarmOfferAt', START)
    await longSession($, on, world, 'terminal', 40_000)
    const ui = await $.ui.mount(BAND)

    expect(await ui.find({ type: 'Text', text: /New tokens per prompt/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Write a handoff prompt/ })).toBeUndefined()
    await ui.unmount()
  })

  test('/token-anatomy autohandoff says where it stands and changes it', LONG, async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world)

    expect((await run($, 'autohandoff')).text).toMatch(/^Automatic handoff is off\. \/token-anatomy autohandoff on writes a handoff prompt/)
    expect((await run($, 'autohandoff on')).text).toMatch(/^Automatic handoff is on: just before the prompt cache lapses for good/)
    expect(world.store.get('autoHandoff')).toBe(true)
    expect((await run($, 'autohandoff off')).text).toMatch(/^Automatic handoff is off/)
    expect(world.store.get('autoHandoff')).toBe(false)
    expect(world.store.get('autoHandoffOfferAt')).toBe(world.clock.now())
    expect((await run($, 'autohandoff maybe')).text).toMatch(/^Usage: /)
    await hours(world, 2)
    expect(world.handoffs).toBe(0)
  })

  test('a session that starts with the choice in the store has it on', LONG, async ($, on) => {
    const world = standIn(on)
    world.store.set('autoHandoff', true)
    await longSession($, on, world)
    await hours(world, 1)
    await until(() => handoffRows(world).length === 1)

    expect(world.handoffs).toBe(1)
  })

  test('where no band draws, the hint is a notice, once a session', async ($, on) => {
    const world = standIn(on)
    await longSession($, on, world, 'vscode')
    await until(() => world.toasts.length === 1)

    expect(world.toasts).toEqual([
      'A new chat is likely cheaper from here: every request re-reads 200k, a new chat starts at about 21k. /token-anatomy handoff writes its first prompt.',
    ])

    await $.turn.start({ turnId: 't2', text: 'next' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 9 }))
    await $.turn.complete({ turnId: 't2', reason: 'answer', answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })
    await world.clock.advance(2_000)
    await until(() => promptRows(world).length === 2)
    expect(world.toasts).toHaveLength(1)
  })
})

describe('robustness', () => {
  test('when every file and process call fails, turns still complete', async ($, on) => {
    const world = standIn(on)
    world.isBroken = true

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.classic.SessionStart({ source: 'startup', transcript_path: TRANSCRIPT })
    await $.turn.start({ turnId: 't1', text: 'hello' })
    const response = await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
    expect(response.usage).toEqual(USAGE_A)

    const result = await $.turn.complete({
      turnId: 't1',
      reason: 'answer',
      answer: 'hi',
      durationMs: 3,
      isAborted: false,
      usage: USAGE_A,
    })
    // The prompt's job fails, is logged, and nothing reaches the session.
    await until(() => world.logs.some(line => line.includes('write prompt 1 failed')))

    expect(result.text).toBe('')
    expect(promptRows(world)).toEqual([])
    expect(world.logs.some(line => line.includes('write prompt 1 failed'))).toBe(true)
  })
})

describe('learning from past sessions', () => {
  const answer = (turnId: string) => ({ turnId, reason: 'answer' as const, answer: '', durationMs: 9, isAborted: false, usage: USAGE_A })

  test('each prompt row counts repeat reads and corrections, and notes a start from a handoff', async ($, on) => {
    const world = standIn(on)
    const handoff = 'You are picking up work on the token chart. Goal: count the repeat reads.'
    world.files.set(`${DIR}/handoffs/old.md`, `${handoff}\n`)

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
    await $.turn.start({ turnId: 't1', text: `${handoff}\n\nGo on.` })
    await drain($.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 }))
    await $.tool.call({ tool: 'Read', file_path: '/w/a.ts' })
    // The same file and part again: a repeat. Another part of it is not.
    await $.tool.call({ tool: 'Read', file_path: '/w/a.ts' })
    await $.tool.call({ tool: 'Read', file_path: '/w/a.ts', offset: 10 })
    // Changed since: reading it again is no repeat.
    await $.tool.call({ tool: 'Edit', file_path: '/w/a.ts', old_string: 'a', new_string: 'b' })
    await $.tool.call({ tool: 'Read', file_path: '/w/a.ts' })
    await $.turn.complete(answer('t1'))
    await until(() => promptRows(world).length === 1)

    await $.turn.start({ turnId: 't2', text: 'No, that is the wrong file' })
    await drain($.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 3 }))
    await $.tool.call({ tool: 'Read', file_path: '/w/a.ts' })
    await $.turn.complete(answer('t2'))
    await until(() => promptRows(world).length === 2)

    const [first, second] = promptRows(world)
    expect(first).toMatchObject({ repeatReads: 1, isCorrection: false, fromHandoff: true })
    expect(second).toMatchObject({ repeatReads: 1, isCorrection: true })
    expect(second?.fromHandoff).toBeUndefined()
  })

  test('sums up the other sessions in the log folder in history.json, this one left out', async ($, on) => {
    const world = standIn(on)
    world.files.set(
      `${DIR}/old-1.jsonl`,
      '{"kind":"context","promptNo":0,"preloadedTokens":20000}\n' +
        '{"kind":"prompt","promptNo":1,"contextAfterTokens":60000,"requests":4,"repeatReads":0,"isCorrection":false,"reason":"answer"}\n',
    )
    world.files.set(LOG, '{"kind":"prompt","promptNo":1,"contextAfterTokens":9000,"requests":1}\n')

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
    await until(() => world.files.has(`${DIR}/history.json`))

    expect(JSON.parse(world.files.get(`${DIR}/history.json`) ?? '{}')).toEqual({
      version: 1,
      sessions: { 'old-1': { mtimeMs: 1, preloaded: 20_000, prompts: [{ n: 1, context: 60_000, requests: 4, slip: 0 }] } },
    })
  })
})

describe('learning from past transcripts', () => {
  test('sums up each transcript once, newest first, and the mod\'s log only for a session whose transcript is gone', async ($, on) => {
    const world = standIn(on)
    world.listsFolders = true
    world.files.set('/home/me/.claude/projects/p/old-2.jsonl', DIGEST_TRANSCRIPT)
    // The mod logged old-2 too: its transcript speaks for it. old-1 has only its log.
    world.files.set(`${DIR}/old-2.jsonl`, '{"kind":"prompt","promptNo":1,"contextAfterTokens":1,"requests":1}\n')
    world.files.set(`${DIR}/old-1.jsonl`, '{"kind":"prompt","promptNo":1,"contextAfterTokens":60000,"requests":4}\n')

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
    await until(() => world.files.has(`${DIR}/history.json`) && world.store.get('learningSince') === 0)

    const history = JSON.parse(world.files.get(`${DIR}/history.json`) ?? '{}') as { sessions: Record<string, Record<string, unknown>> }
    expect(Object.keys(history.sessions).sort()).toEqual(['old-1', 'old-2'])
    expect(history.sessions['old-2']).toMatchObject({ source: 'transcript', size: DIGEST_TRANSCRIPT.length, preloaded: 20_005 })
    expect((history.sessions['old-2']?.prompts as unknown[]).length).toBe(4)
    expect(history.sessions['old-1']).toMatchObject({ prompts: [{ n: 1, context: 60_000, requests: 4 }] })
    expect(history.sessions['old-1']?.source).toBeUndefined()
  })

  test('while another session is reading the transcripts, it learns from what is saved and reads none', async ($, on) => {
    const world = standIn(on)
    world.listsFolders = true
    world.files.set('/home/me/.claude/projects/p/old-2.jsonl', DIGEST_TRANSCRIPT)
    world.store.set('learningSince', START - 60_000)

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
    await until(() => false, 300)

    expect(world.files.has(`${DIR}/history.json`)).toBe(false)
    expect(world.store.get('learningSince')).toBe(START - 60_000)
  })
})
