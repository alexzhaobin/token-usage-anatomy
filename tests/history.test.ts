import { describe, expect, test } from 'claude-code/testing'

import {
  START,
  agentsByPrompt,
  barOf,
  dropSuperseded,
  lastPromptAt,
  pastPrompts,
  promptsInOrder,
  rebuildMissing,
  restore,
  runStarts,
  unrecorded,
} from '../hooks/history'
import type { Row } from '../hooks/rows'
import type { TranscriptEntry } from '../hooks/transcript'
import { DIGEST } from './fixtures/digest'

const at = (time: string): number => Date.parse(`2026-12-01T${time}.000Z`)
const iso = (time: string): string => `2026-12-01T${time}.000Z`

/** A prompt row the mod recorded, listing its requests as [input, cache creation, cache read, output]. */
const recorded = (promptNo: number, time: string, requests: number[][], extra: Record<string, unknown> = {}): Row => ({
  kind: 'prompt',
  at: iso(time),
  promptNo,
  durationMs: 4_000,
  requests: requests.length,
  requestDetail: requests,
  sessionCostDeltaUsd: 0.1,
  ...extra,
})

describe('pastPrompts', () => {
  const prompts = pastPrompts(DIGEST)

  test('a turn counts once a response follows it, and a response\'s lines are one request', () => {
    expect(prompts.map(prompt => [prompt.origin, prompt.requests.length])).toEqual([
      ['human', 3],
      ['peer', 1],
      ['human', 1],
      // The /model line had no response: no turn.
      ['task_notification', 1],
    ])
    expect(prompts[0]).toMatchObject({ startedAt: at('10:00:00'), endedAt: at('10:00:12'), text: 'Pick up the handoff: "timestamp":"x" and a\ttab' })
    // The second line of the first response held the tool call.
    expect(prompts[0]?.requests[0]).toMatchObject({ id: 'req_1', at: at('10:00:06'), toolUses: 1, cacheCreationTokens: 20_000 })
  })

  test('reads what the API reported beside the four counts', () => {
    expect(prompts[0]?.requests[1]).toMatchObject({ thinkingTokens: 30, cacheWrite5mTokens: 1_000, model: 'claude-opus-5-5', isFast: false, isUsOnly: false })
    expect(prompts[0]?.requests[0]?.thinkingTokens).toBeUndefined()
    expect(prompts[2]?.requests[0]).toMatchObject({ model: 'claude-haiku-5-5', isFast: true, isUsOnly: true })
  })

  test('only a typed prompt\'s text is read, and the gap before each turn is kept', () => {
    expect(prompts.map(prompt => prompt.text.length > 0)).toEqual([true, false, true, false])
    expect(prompts.map(prompt => prompt.idleMs)).toEqual([undefined, 1_788_000, 1_796_000, 1_197_000])
  })

  test('a cache miss is told from what the request before left in the cache', () => {
    // After the compaction: 24,700 cached, 9,000 read.
    expect(prompts[3]?.requests[0]?.cacheLost).toBe(15_700)
    expect(prompts.slice(0, 3).flatMap(prompt => prompt.requests.map(request => request.cacheLost))).toEqual([0, 0, 0, 0, 0])
  })

  test('a turn still being answered when the session started is left to that session', () => {
    // Started before, answered after: it straddles the start.
    expect(pastPrompts(DIGEST, at('11:00:01'))).toHaveLength(2)
    expect(pastPrompts(DIGEST, at('10:00:00'))).toHaveLength(0)
    expect(pastPrompts(DIGEST, at('12:00:00'))).toHaveLength(4)
  })
})

describe('rebuildMissing', () => {
  const prompts = pastPrompts(DIGEST)

  test('a chat the mod never recorded: every prompt as a row marked rebuilt', () => {
    const rows = rebuildMissing(prompts, [], true)

    expect(rows.map(row => row.promptNo)).toEqual([1, 2, 3, 4])
    expect(rows.every(row => row.source === 'transcript' && row.kind === 'prompt')).toBe(true)
    expect(rows[0]).toMatchObject({
      // When its last response was written.
      at: iso('10:00:12'),
      durationMs: 12_000,
      label: 'Pick up the handoff: "timestamp":"x" an…',
      model: 'claude-opus-5-5',
      requests: 3,
      inputTokens: 15,
      cacheCreationTokens: 24_000,
      cacheReadTokens: 43_000,
      cacheWrite5mTokens: 1_000,
      cacheWrite1hTokens: 23_000,
      outputTokens: 150,
      reasoningTokens: 30,
      reasoningMethod: 'reported',
      contextTokens: 24_005,
      transcriptRequests: 3,
    })
    // $4 x 15 + $0.20 x 43,000 + $5 x 1,000 + $8 x 23,000 + $20 x 150 per million tokens.
    expect(rows[0]?.estCostUsd).toBe(0.20066)
    expect(rows[1]).toMatchObject({ idleBeforeMs: 1_788_000, requests: 1 })
    expect(rows[2]).toMatchObject({ model: 'claude-haiku-5-5', fastRequests: 1, usOnlyRequests: 1 })
    expect(rows[3]).toMatchObject({ cacheMissRequests: 1, cacheLostTokens: 15_700 })
  })

  test('once rebuilt, nothing is missing: the rows list their requests', () => {
    expect(unrecorded(prompts, rebuildMissing(prompts, [], true))).toEqual([])
  })

  test('what only the hooks measure is left out, not guessed', () => {
    const [row] = rebuildMissing(prompts, [], true)

    for (const field of ['tools', 'toolResultTokensEst', 'unattributedUsd', 'overUsd', 'sessionCostUsd', 'contextWindow', 'contextAfterTokens', 'repeatReads', 'turnId']) {
      expect(row).not.toHaveProperty(field)
    }

    // No request of a peer's turn reported its thinking: no method is claimed.
    expect(rebuildMissing(prompts, [], true)[1]).not.toHaveProperty('reasoningMethod')
  })

  test('prompt text is kept only where the person stores it, and never for a turn they did not type', () => {
    expect(rebuildMissing(prompts, [], false)[0]).not.toHaveProperty('prompt')
    expect(rebuildMissing(prompts, [], false)[0]).not.toHaveProperty('label')
    expect(rebuildMissing(prompts, [], true)[1]).not.toHaveProperty('label')
  })

  test('the mod installed mid-chat: only the prompts from before it, numbered by their place', () => {
    // The mod recorded the third prompt (its request, req_5) as its first.
    const logged = [recorded(1, '11:00:05', [[5, 200, 24_500, 50]])]
    const rows = rebuildMissing(prompts, logged, true)

    expect(rows.map(row => [row.promptNo, row.at])).toEqual([
      [1, iso('10:00:12')],
      [2, iso('10:30:04')],
      // After the recorded prompt, which is third.
      [4, iso('11:20:02')],
    ])
  })
})

describe('unrecorded', () => {
  const prompts = pastPrompts(DIGEST)

  test('a prompt is in the log when a row lists one of its requests', () => {
    // Rows without the check against Claude Code's cost count: only their requests speak.
    const unchecked = { sessionCostDeltaUsd: undefined }
    const logged = [recorded(1, '10:00:13', [[5, 3_000, 20_000, 50]], unchecked), recorded(2, '11:20:03', [[5, 1_000, 9_000, 50]], unchecked)]

    expect(unrecorded(prompts, logged).map(prompt => prompt.origin)).toEqual(['peer', 'human'])
  })

  test('a row from before requests were listed covers the prompt it was written after', () => {
    const logged: Row[] = [{ kind: 'prompt', at: iso('10:30:05'), promptNo: 1 }]

    expect(unrecorded(prompts, logged).map(prompt => prompt.startedAt)).toEqual([at('10:00:00'), at('11:00:00'), at('11:20:00')])
  })

  test('a turn the mod was running for and missed is not rebuilt: the next row already counts its cost', () => {
    // The mod started at 10:20 and wrote the third prompt. The peer's turn at
    // 10:30 has no row, and its cost is in the third prompt's check.
    const logged: Row[] = [{ kind: START, at: iso('10:20:00') }, recorded(1, '11:00:05', [[5, 200, 24_500, 50]])]

    expect(unrecorded(prompts, logged).map(prompt => prompt.startedAt)).toEqual([
      // Before the mod started.
      at('10:00:00'),
      // After its last row: no row counts it.
      at('11:20:00'),
    ])
  })

  test('not where the mod started again in between, or where the row holds no check', () => {
    const later: Row[] = [{ kind: START, at: iso('10:20:00') }, { kind: START, at: iso('10:45:00') }, recorded(1, '11:00:05', [[5, 200, 24_500, 50]])]
    expect(unrecorded(prompts, later).map(prompt => prompt.origin)).toEqual(['human', 'peer', 'task_notification'])

    const unchecked: Row[] = [{ kind: START, at: iso('10:20:00') }, recorded(1, '11:00:05', [[5, 200, 24_500, 50]], { sessionCostDeltaUsd: undefined })]
    expect(unrecorded(prompts, unchecked).map(prompt => prompt.origin)).toEqual(['human', 'peer', 'task_notification'])
  })
})

describe('runStarts', () => {
  test('a start row, a snapshot before the first prompt, else numbering that starts over', () => {
    const rows: Row[] = [
      { kind: 'context', at: iso('09:00:00'), promptNo: 0 },
      recorded(1, '09:01:00', []),
      recorded(2, '09:05:00', []),
      // An earlier version numbered from 1 again in each process: the run began before this turn.
      recorded(1, '10:00:04', []),
      { kind: START, at: iso('11:00:00') },
      recorded(3, '11:01:00', []),
      // A rebuilt row says nothing about when the mod ran.
      recorded(1, '08:00:00', [], { source: 'transcript' }),
    ]

    expect(runStarts(rows)).toEqual([at('09:00:00'), at('10:00:00'), at('11:00:00')])
    // No snapshot and no start row: the first recorded turn is where the run began.
    expect(runStarts([recorded(1, '09:01:00', [])])).toEqual([at('09:00:56')])
  })
})

describe('the log wins', () => {
  const a = recorded(1, '10:00:10', [[1, 2, 3, 4]])
  const b = recorded(1, '10:00:09', [[1, 2, 3, 4], [9, 9, 9, 9]], { source: 'transcript' })
  const c = recorded(2, '09:00:00', [[5, 5, 5, 5]], { source: 'transcript' })
  const again = recorded(2, '09:00:00', [[5, 5, 5, 5]], { source: 'transcript' })

  test('a rebuilt prompt gives way to a recorded one that lists one of its requests, and to an earlier copy', () => {
    expect(dropSuperseded([b, a, c, again])).toEqual([a, c])
    // Other rows pass through.
    expect(dropSuperseded([{ kind: 'context', at: iso('10:00:00') }, a])).toHaveLength(2)
  })

  test('prompts in the order they were sent, whatever order they were written in', () => {
    expect(promptsInOrder([a, b, c, again])).toEqual([c, a])
    expect(lastPromptAt([a, c])).toBe(at('10:00:10'))
    expect(lastPromptAt([])).toBeUndefined()
  })
})

describe('restore', () => {
  const rows: Row[] = [
    // A session resumed under an earlier version: its numbers start over.
    recorded(1, '09:00:00', [[10, 2_000, 5_000, 300]], {
      label: 'Explain the log fields',
      inputTokens: 10,
      cacheReadTokens: 5_000,
      cacheCreationTokens: 2_000,
      outputTokens: 300,
      reasoningTokens: 120,
      answerTokens: 180,
      estCostParts: { input: 0.00004, cacheRead: 0.001, cacheWrite: 0.016, reasoning: 0.0024, answer: 0.0036 },
      estSubagentUsd: 0.5,
      subagents: { tokens: { input: 1, cacheRead: 900, cacheWrite: 0, reasoning: 0, answer: 20 } },
      unattributedUsd: 0.007,
      contextAfterTokens: 7_310,
      contextWindow: 200_000,
      cacheLostTokens: 3_000,
    }),
    recorded(1, '10:00:00', [[4, 300, 7_000, 50], [3, 100, 7_300, 40]], { contextTokens: 7_403 }),
    recorded(1, '08:00:00', [[5, 20_000, 0, 50]], { source: 'transcript', contextTokens: 20_005 }),
  ]
  const restored = restore(rows, 1_000_000)

  test('every prompt\'s bar, numbered in the order they were sent', () => {
    expect(restored.bars.map(bar => bar.n)).toEqual([1, 2, 3])
    expect(restored.bars[1]).toEqual({
      n: 2,
      label: 'Explain the log fields',
      tokens: { input: 10, cacheRead: 5_000, cacheWrite: 2_000, reasoning: 120, answer: 180 },
      subagentTokens: 921,
      subagentCacheRead: 900,
      parts: { input: 0.00004, cacheRead: 0.001, cacheWrite: 0.016, reasoning: 0.0024, answer: 0.0036 },
      subagentUsd: 0.5,
      unattributedUsd: 0.007,
      overUsd: 0,
      requests: 1,
      context: { tokens: 7_310, window: 200_000 },
      cacheLost: 3_000,
    })
  })

  test('a rebuilt bar says so; a bar with no label shows its number, and takes the session\'s window', () => {
    expect(restored.bars[0]).toMatchObject({ n: 1, label: '#1', isRebuilt: true, context: { tokens: 20_005, window: 1_000_000 } })
    expect(restored.bars[2]).toMatchObject({ n: 3, label: '#3', context: { tokens: 7_403, window: 1_000_000 } })
    expect(restored.bars[2]).not.toHaveProperty('isRebuilt')
  })

  test('what the last request left in the cache, for the next one\'s miss', () => {
    expect(restored.cachedTokens).toBe(7_400)
    expect(restore([], 1_000_000)).toEqual({ bars: [] })
  })

  test('a label from the stored prompt where the row has none', () => {
    expect(barOf({ kind: 'prompt', at: iso('09:00:00'), prompt: 'Fix   the\nparser' }, 4, 1_000_000).label).toBe('Fix the parser')
  })
})

describe('agentsByPrompt', () => {
  const prompts = pastPrompts(DIGEST)
  const entry = (id: string, time: string, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
    isSidechain: true,
    id,
    inputTokens: 7,
    outputTokens: 20,
    cacheReadTokens: 900,
    cacheCreationTokens: 0,
    isFast: false,
    isUsOnly: false,
    at: at(time),
    model: 'claude-opus-5-5',
    ...extra,
  })

  test('a request counts under the prompt that was the latest when it was answered', () => {
    const agents = [
      // Began under the first prompt and finished under the second.
      { id: 'a1', type: 'Explore', description: 'Find the parser', entries: [entry('r1', '10:00:08'), entry('r2', '10:00:11'), entry('r3', '10:31:00')] },
      { id: 'a2', entries: [entry('r4', '11:20:05', { thinkingTokens: 5, cacheWrite5mTokens: 0 })] },
    ]
    const [first, second, third, fourth] = agentsByPrompt(prompts, agents)

    expect(first).toMatchObject({ starts: 1, runs: 0, agentCount: 1, requests: 2, tokens: { input: 14, cacheRead: 1_800, answer: 40 } })
    expect(first?.agents[0]).toMatchObject({ id: 'a1', type: 'Explore', description: 'Find the parser', requests: 2 })
    expect(second).toMatchObject({ starts: 0, runs: 1, requests: 1 })
    expect(third).toBeUndefined()
    expect(fourth).toMatchObject({ starts: 1, runs: 1, requests: 1, tokens: { reasoning: 5, answer: 15 } })
    // $4 x 7 + $0.20 x 900 + $20 x 20 per million tokens.
    expect(fourth?.estCostUsd).toBe(0.000608)
  })

  test('a request answered once the session was running is left to it; one with no time cannot be placed', () => {
    const agents = [{ id: 'a1', entries: [entry('r1', '10:00:08'), entry('r2', '11:30:00'), { ...entry('r3', '10:00:09'), at: undefined }] }]
    const summary = agentsByPrompt(prompts, agents, at('11:25:00'))

    expect(summary.map(item => item?.requests)).toEqual([1, undefined, undefined, undefined])
  })

  test('the rebuilt row holds them', () => {
    const agents = [{ id: 'a1', entries: [entry('r1', '10:00:08')] }]
    const [row] = rebuildMissing(prompts, [], true, agentsByPrompt(prompts, agents))

    expect(row).toMatchObject({ subagents: { requests: 1, agentCount: 1 } })
    expect(row?.estSubagentUsd).toBe(0.000608)
  })
})
