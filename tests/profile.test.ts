import { describe, expect, test } from 'claude-code/testing'

import {
  historyText,
  isCorrection,
  isFromHandoff,
  lapseChance,
  learnProfile,
  learnSlip,
  parseHistory,
  parseLogRows,
  promptsLeft,
  summariseRows,
} from '../hooks/profile'
import type { PromptPoint, SessionSummary } from '../hooks/profile'

const HOUR = 3_600_000
const TEN_MINUTES = 600_000

/** A session of five prompts: 20k preloaded, `first` read in the first prompt, then 6k more each. */
function session(first: number, fromHandoff = false): SessionSummary {
  const idle = [undefined, TEN_MINUTES, TEN_MINUTES, 2 * HOUR, TEN_MINUTES]

  return {
    mtimeMs: 1,
    preloaded: 20_000,
    ...(fromHandoff ? { fromHandoff } : {}),
    prompts: idle.map((idleMs, i) => ({
      n: i + 1,
      context: 20_000 + first + i * 6_000,
      requests: 8,
      ...(idleMs === undefined ? {} : { idleMs }),
    })),
  }
}

describe('summariseRows', () => {
  test('keeps what the learning needs from the log rows, slip signals only where counted', () => {
    const text = [
      '{"kind":"context","promptNo":0,"preloadedTokens":21000}',
      '{"kind":"prompt","promptNo":2,"contextAfterTokens":70000,"idleBeforeMs":5000,"requests":3,"repeatReads":1,"isCorrection":true,"reason":"answer"}',
      '{"kind":"prompt","promptNo":1,"contextTokens":60000,"requests":5,"fromHandoff":true}',
      'not json',
      '{"kind":"prompt","promptNo":3,"contextAfterTokens":75000,"requests":2,"repeatReads":0,"reason":"aborted"}',
    ].join('\n')

    expect(summariseRows(parseLogRows(text), 9)).toEqual({
      mtimeMs: 9,
      preloaded: 21_000,
      fromHandoff: true,
      prompts: [
        { n: 1, context: 60_000, requests: 5 },
        { n: 2, context: 70_000, idleMs: 5_000, requests: 3, slip: 2 },
        { n: 3, context: 75_000, requests: 2, slip: 1 },
      ],
    })
  })

  test('history.json round-trips, and a broken or older one is read as empty', () => {
    const sessions = { a: session(40_000) }

    expect(parseHistory(historyText(sessions))).toEqual(sessions)
    expect(parseHistory('{"version":0,"sessions":{}}')).toEqual({})
    expect(parseHistory('')).toEqual({})
  })
})

describe('learnProfile', () => {
  const profile = learnProfile(Array.from({ length: 6 }, () => session(40_000)))

  test('learns the requests, the growth and what a new chat reads back beyond it', () => {
    expect(profile).toMatchObject({ sessions: 6, requestsPerPrompt: 8, growthPerPrompt: 6_000, rebuildTokens: 34_000 })
    expect(profile.slip).toBeUndefined()
  })

  test('the chance of a lapse, from the gaps between prompts', () => {
    // 24 gaps, 6 of them two hours.
    expect(lapseChance(profile, HOUR)).toBe(0.25)
    expect(lapseChance(profile, 5 * 60_000)).toBe(1)
    expect(lapseChance(learnProfile([session(40_000)]), HOUR)).toBeUndefined()
  })

  test('the prompts left, from sessions that went past this one', () => {
    expect(promptsLeft(profile, 3)).toBe(2)
    expect(promptsLeft(profile, 5)).toBeUndefined()
  })

  test('chats started from a handoff speak for what a new chat reads, once there are enough', () => {
    const handed = Array.from({ length: 5 }, () => session(16_000, true))

    expect(learnProfile([...handed, ...Array.from({ length: 6 }, () => session(40_000))]).rebuildTokens).toBe(10_000)
    expect(learnProfile([...handed.slice(1), ...Array.from({ length: 6 }, () => session(40_000))]).rebuildTokens).toBe(34_000)
  })

  test('too little history teaches nothing', () => {
    expect(learnProfile([session(40_000)])).toEqual({ sessions: 1, gaps: [TEN_MINUTES, TEN_MINUTES, TEN_MINUTES, 2 * HOUR], lengths: [5] })
  })
})

describe('learnSlip', () => {
  // One prompt every 1k of context up to 299k: one in ten slips, and one in
  // two from 176k.
  const points = (from: number): PromptPoint[] =>
    Array.from({ length: 300 }, (_, i) => ({ n: i + 1, context: i * 1_000, slip: (i * 1_000 >= from ? i % 2 === 0 : i % 10 === 0) ? 1 : 0 }))

  test('finds the band where the slips rise and stay up', () => {
    expect(learnSlip(points(176_000))).toEqual({ tokens: 175_000 })
  })

  test('says none where they never rise, and nothing on too few prompts', () => {
    expect(learnSlip(points(1_000_000))).toBe('none')
    expect(learnSlip(points(176_000).slice(0, 100))).toBeUndefined()
  })
})

describe('the signals', () => {
  test('a correction opens with a no or says something was forgotten; plain requests are not', () => {
    for (const text of ['No, use the other file', 'nope', "That's not what I asked", 'Still failing', 'Why did you delete it?', 'you forgot the tests', 'As I said, keep it short']) {
      expect(isCorrection(text)).toBe(true)
    }

    for (const text of ['Now add the tests', 'Note the price', 'Is there nothing else?', 'Notice the gap']) {
      expect(isCorrection(text)).toBe(false)
    }
  })

  test('a first prompt from a handoff holds its opening, whitespace aside', () => {
    const handoff = 'You are picking up work on the token-usage-anatomy mod.\n\nGoal: learn from past sessions.'

    expect(isFromHandoff(`${handoff.replace(/\n\n/g, '\n')}\n\nCarry on.`, ['other text that is long enough to count here', handoff])).toBe(true)
    expect(isFromHandoff('Fix the band', [handoff])).toBe(false)
    expect(isFromHandoff('short', ['short'])).toBe(false)
  })
})
