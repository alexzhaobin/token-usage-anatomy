import { describe, expect, test } from 'claude-code/testing'
import type { SessionUsage } from 'claude-code'

import { buildHandoffRow, buildKeepWarmRow, buildPromptRow, labelOf, preloadedOf } from '../hooks/rows'
import { MIN_CACHE_LOST, cacheLostOf, priceStep } from '../hooks/steps'
import type { Step } from '../hooks/steps'
import { Agents, subagentPath, summarise } from '../hooks/subagents'

const step = (overrides: Partial<Step> = {}): Step => ({
  index: 0,
  model: 'claude-sonnet-5-5',
  requestedModel: 'claude-sonnet-5-5',
  tokens: { inputTokens: 1_000, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 1_000 },
  hasUsage: true,
  stopReason: 'end_turn',
  toolUses: 0,
  chars: { thinking: 0, text: 4_000, toolInput: 0 },
  startedAt: 0,
  endedAt: 500,
  cacheLost: 0,
  isCold: false,
  ...overrides,
})

/** Dollars in millionths, so float noise never fails a test. */
const micro = (usd: number): number => Math.round(usd * 1e6)

// $2 input + $10 output per million: 1,000 + 1,000 tokens cost $0.012.
const base = {
  at: '2026-11-05T00:00:00.000Z',
  promptNo: 3,
  turnId: 't',
  reason: 'answer',
  durationMs: 10,
  tools: {},
  transcriptRequests: 0,
  repeatReads: 0,
  isCorrection: false,
}

describe('buildPromptRow', () => {
  test('engine growth beyond the priced requests is unattributed', () => {
    const built = buildPromptRow({ ...base, steps: [priceStep(step(), undefined)], engine: { deltaUsd: 0.02 } })

    expect(micro(built.unattributedUsd)).toBe(8_000)
    expect(built.overUsd).toBe(0)
    expect(built.row).toMatchObject({ estCostUsd: 0.012, cacheHitPct: 0, cacheMissRequests: 0, requests: 1 })
  })

  test('pricing above the engine is "over", never hidden', () => {
    const built = buildPromptRow({ ...base, steps: [priceStep(step(), undefined)], engine: { deltaUsd: 0.002 } })

    expect(built.unattributedUsd).toBe(0)
    expect(micro(built.overUsd)).toBe(10_000)
  })

  test('a difference under half a tenth of a cent is noise', () => {
    const built = buildPromptRow({ ...base, steps: [priceStep(step(), undefined)], engine: { deltaUsd: 0.0122 } })

    expect([built.unattributedUsd, built.overUsd]).toEqual([0, 0])
  })

  test('with no steps, the turn usage is priced as one request', () => {
    const built = buildPromptRow({
      ...base,
      steps: [],
      fallbackUsage: {
        input_tokens: 1_000,
        output_tokens: 1_000,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        model: 'claude-sonnet-5-5',
      },
      engine: {},
    })

    expect(built.row.estCostUsd).toBe(0.012)
  })

  test('a miss counts what the request before had cached', () => {
    const missed = step({ cacheLost: 40_000, isCold: true, tokens: { inputTokens: 5, cacheReadTokens: 25_000, cacheCreationTokens: 41_000, outputTokens: 10 } })
    const built = buildPromptRow({ ...base, steps: [priceStep(missed, undefined), priceStep(step(), undefined)], engine: {} })

    expect(built.row).toMatchObject({ cacheMissRequests: 1, cacheLostTokens: 40_000, recachedTokens: 41_000 })
  })

  test('keep-warm requests are counted beside the prompt, never as unattributed', () => {
    // The engine's count grew by the prompt's $0.012 and a renewal's $0.004.
    const built = buildPromptRow({
      ...base,
      steps: [priceStep(step(), undefined)],
      keepWarm: { requests: 2, cacheReadTokens: 40_000, costUsd: 0.004 },
      cacheKeptTokens: 20_000,
      engine: { deltaUsd: 0.016 },
    })

    expect(built.unattributedUsd).toBe(0)
    expect(built.overUsd).toBe(0)
    expect(built.row).toMatchObject({
      keepWarmRequests: 2,
      keepWarmCacheReadTokens: 40_000,
      keepWarmCostUsd: 0.004,
      cacheKeptTokens: 20_000,
    })
    expect('keepWarmRequests' in buildPromptRow({ ...base, steps: [], engine: {} }).row).toBe(false)
  })

  test('no prompt text unless given', () => {
    const built = buildPromptRow({ ...base, steps: [], engine: {} })

    expect('label' in built.row).toBe(false)
    expect('prompt' in built.row).toBe(false)
  })
})

describe('buildKeepWarmRow', () => {
  test('what the request read and cost, and which renewal it was', () => {
    const row = buildKeepWarmRow({
      at: '2026-11-05T00:00:00.000Z',
      promptNo: 3,
      model: 'claude-sonnet-5-5',
      outcome: 'extended',
      extend: 1,
      limit: 2,
      ttlMs: 3_600_000,
      tokens: { inputTokens: 30, outputTokens: 4, cacheReadTokens: 100_000, cacheCreationTokens: 0 },
      costUsd: 0.0101,
    })

    expect(row).toMatchObject({ kind: 'keepwarm', outcome: 'extended', extend: 1, limit: 2, cacheReadTokens: 100_000, estCostUsd: 0.0101 })
    expect('reason' in row).toBe(false)
  })
})

describe('buildHandoffRow', () => {
  test('what the request took and how long the prompt is, never the prompt', () => {
    const row = buildHandoffRow({
      at: '2026-11-05T00:00:00.000Z',
      promptNo: 3,
      model: 'claude-sonnet-5-5',
      isAuto: true,
      handoffTokens: 800,
      tokens: { inputTokens: 200, outputTokens: 1_500, cacheReadTokens: 100_000, cacheCreationTokens: 0 },
      costUsd: 0.0254,
    })

    expect(row).toMatchObject({ kind: 'handoff', isAuto: true, handoffTokens: 800, cacheReadTokens: 100_000, outputTokens: 1_500, estCostUsd: 0.0254 })
    expect(Object.keys(row)).not.toContain('text')
  })

  test('its price is counted beside the next prompt, never as unattributed', () => {
    const built = buildPromptRow({ ...base, steps: [priceStep(step(), undefined)], handoffUsd: 0.0254, engine: { deltaUsd: 0.0374 } })

    expect(built.unattributedUsd).toBe(0)
    expect(built.row.handoffCostUsd).toBe(0.0254)
  })
})

describe('cacheLostOf', () => {
  const tokens = (cacheReadTokens: number) => ({ inputTokens: 1, cacheReadTokens, cacheCreationTokens: 0, outputTokens: 1 })

  test('what the previous request cached, less what this one read', () => {
    // A cold cache after a pause: only the system prompt is read.
    expect(cacheLostOf(300_000, tokens(25_000))).toBe(275_000)
    // A warm one reads all of it and more.
    expect(cacheLostOf(300_000, tokens(301_000))).toBe(0)
  })

  test('nothing to lose before the first request', () => {
    expect(cacheLostOf(undefined, tokens(0))).toBe(0)
  })

  test('a miss is at least one cache block', () => {
    expect(MIN_CACHE_LOST).toBe(1_024)
  })
})

describe('labelOf', () => {
  test('first words, whitespace collapsed, cut at 40', () => {
    expect(labelOf('  fix\n\n the   parser ')).toBe('fix the parser')
    expect(labelOf('')).toBe('(continued)')
    expect(labelOf('a'.repeat(60))).toHaveLength(40)
  })
})

describe('preloadedOf', () => {
  test('every used category but the messages, largest first', () => {
    const usage = {
      startedAt: 0,
      rateLimits: [],
      context: {
        window: 1_000_000,
        breakdown: {
          categories: [
            { name: 'System prompt', tokens: 6_000, kind: 'used', isDeferred: false, color: '' },
            { name: 'Messages', tokens: 50_000, kind: 'used', isDeferred: false, color: '' },
            { name: 'System tools', tokens: 12_500, kind: 'used', isDeferred: false, color: '' },
            { name: 'Free space', tokens: 900_000, kind: 'free', isDeferred: false, color: '' },
          ],
        },
      },
    } as unknown as SessionUsage

    expect(preloadedOf(usage)).toEqual({
      tokens: 18_500,
      window: 1_000_000,
      parts: [
        { name: 'System tools', tokens: 12_500 },
        { name: 'System prompt', tokens: 6_000 },
      ],
    })
  })
})

describe('subagents', () => {
  test('their transcripts sit beside the session transcript', () => {
    expect(subagentPath('/p/abc.jsonl', 'a1')).toBe('/p/abc/subagents/agent-a1.jsonl')
  })

  test('a run that outlasts its prompt: started in one row, finished in the next', () => {
    const agents = new Agents()

    // Prompt 1: the agent starts and is still running when the prompt ends.
    agents.started('a1')
    agents.started('a1') // a second turn of the same run is not a second start
    const first = agents.pending()
    expect(first.map(agent => ({ starts: agent.starts, runs: agent.runs, isRunning: agent.isRunning }))).toEqual([
      { starts: 1, runs: 0, isRunning: true },
    ])
    agents.settle(first)

    // Prompt 2: it finishes, having started earlier.
    agents.ended('a1')
    const second = agents.pending()
    expect(second.map(agent => ({ starts: agent.starts, runs: agent.runs, isRunning: agent.isRunning }))).toEqual([
      { starts: 0, runs: 1, isRunning: false },
    ])
    agents.settle(second)

    // Finished agents are forgotten; a new run counts afresh.
    expect(agents.pending()).toEqual([])
    agents.started('a1')
    expect(agents.pending()[0]?.starts).toBe(1)
  })

  test('summed per prompt, with each agent listed', () => {
    const agent = { id: 'a1', steps: [], starts: 1, runs: 1, isRunning: false, tools: { Read: { calls: 2, resultChars: 80, errors: 0 } }, offset: 0, seen: new Set<string>() }
    const summary = summarise([{ agent, steps: [priceStep(step(), undefined)], type: 'Explore', description: 'Find the parser' }])

    expect(summary).toMatchObject({ starts: 1, runs: 1, agentCount: 1, requests: 1, estCostUsd: 0.012 })
    expect(summary?.agents[0]).toMatchObject({ id: 'a1', type: 'Explore', starts: 1, runs: 1, requests: 1, tools: { Read: { calls: 2 } } })
    expect(summarise([])).toBeUndefined()
  })
})

describe('slip signals', () => {
  test('repeat reads and a correction are counted, a handoff start noted only when true', () => {
    const plain = buildPromptRow({ ...base, steps: [], engine: {} }).row
    const slipped = buildPromptRow({ ...base, steps: [], engine: {}, repeatReads: 2, isCorrection: true, fromHandoff: true }).row

    expect(plain).toMatchObject({ repeatReads: 0, isCorrection: false })
    expect(plain.fromHandoff).toBeUndefined()
    expect(slipped).toMatchObject({ repeatReads: 2, isCorrection: true, fromHandoff: true })
  })
})
