import { describe, expect, test } from 'claude-code/testing'

import { HANDOFF_TOKENS, advise, adviceFor, adviceLine, adviceNotice, isFresh, isHandoffWorthIt, requestsPerPrompt } from '../hooks/advice'
import type { AdviceInput, SessionFacts } from '../hooks/advice'
import { HANDOFF_PROMPT, failureText, handoffPath, textTokens } from '../hooks/handoff'
import { ONE_HOUR } from '../hooks/state'
import type { CostRow } from '../types'

/** Dollars in millionths, so float noise never fails a test. */
const micro = (usd: number): number => Math.round(usd * 1e6)

// Claude Opus 5 per million tokens: cache read $0.50, 1-hour write $10,
// 5-minute write $6.25, output $25.
const base: AdviceInput = {
  contextTokens: 200_000,
  preloadedTokens: 23_000,
  handoffTokens: HANDOFF_TOKENS,
  hasHandoff: false,
  requestsPerPrompt: 8,
  isCold: false,
  ttlMs: ONE_HOUR,
  model: 'claude-opus-5',
}

describe('advise', () => {
  test('a long context and prompts of many requests: a new chat pays back within the next prompt', () => {
    const advice = advise(base)

    // Here: 8 reads of 200k. There: the handoff (a read of 200k and 2k of
    // output), a 1-hour write of 24k, then 7 reads of 24k.
    expect(advice).toMatchObject({ contextTokens: 200_000, freshTokens: 24_000, paybackPrompts: 1, isCheaper: true, isLong: true, isSuggested: true })
    expect(micro(advice?.hereUsd ?? 0)).toBe(800_000)
    expect(micro(advice?.newUsd ?? 0)).toBe(474_000)
  })

  test('the same context in a chat of one request a prompt takes five prompts: not cheaper, but long enough to hint', () => {
    // 290k of extra cost up front, 88k saved per request: 4.3 requests.
    expect(advise({ ...base, requestsPerPrompt: 1 })).toMatchObject({ paybackPrompts: 5, isCheaper: false, isLong: true, isSuggested: true })
  })

  test('long from 150k: below it, a slow payback is no hint', () => {
    expect(advise({ ...base, contextTokens: 150_000, requestsPerPrompt: 1 })).toMatchObject({ isCheaper: false, isLong: true, isSuggested: true })
    expect(advise({ ...base, contextTokens: 149_999, requestsPerPrompt: 1 })).toMatchObject({ isCheaper: false, isLong: false, isSuggested: false })
  })

  test('not long when a new chat would start less than 30k smaller', () => {
    expect(advise({ ...base, preloadedTokens: 175_000, requestsPerPrompt: 1 })).toMatchObject({ isLong: false, isSuggested: false })
  })

  test('a middling context takes three prompts: no hint', () => {
    expect(advise({ ...base, contextTokens: 60_000 })).toMatchObject({ paybackPrompts: 3, isSuggested: false })
  })

  test('a cold cache with a handoff saved: cheaper from the first request', () => {
    // Here the next request writes 200k again ($2.00); there it writes 24k.
    const advice = advise({ ...base, isCold: true, hasHandoff: true, requestsPerPrompt: 1 })

    expect(advice).toMatchObject({ paybackPrompts: 1, isSuggested: true })
    expect(micro(advice?.hereUsd ?? 0)).toBe(2_000_000)
    expect(micro(advice?.newUsd ?? 0)).toBe(240_000)
  })

  test('a cold cache with no handoff: writing one costs what carrying on does, so the payback is as when warm', () => {
    expect(advise({ ...base, isCold: true })).toMatchObject({ paybackPrompts: 1, isSuggested: true })
    expect(advise({ ...base, isCold: true, requestsPerPrompt: 1 })).toMatchObject({ paybackPrompts: 5, isCheaper: false })
  })

  test('no hint for a saving under 30k tokens, and no advice when a new chat is no smaller', () => {
    expect(advise({ ...base, contextTokens: 50_000, isCold: true, hasHandoff: true })).toMatchObject({ paybackPrompts: 1, isSuggested: false })
    expect(advise({ ...base, contextTokens: 24_000 })).toBeUndefined()
  })

  test('what a new chat reads back in its first prompt makes it start larger', () => {
    expect(advise({ ...base, rebuildTokens: 34_000 })).toMatchObject({ freshTokens: 58_000 })
  })

  test('a payback after the session would likely have ended is no saving', () => {
    // Three requests a prompt: 4.3 requests to pay back is within 2 prompts.
    expect(advise({ ...base, requestsPerPrompt: 3 })).toMatchObject({ paybackPrompts: 2, isCheaper: true })
    expect(advise({ ...base, requestsPerPrompt: 3, promptsLeft: 1 })).toMatchObject({ paybackPrompts: 2, isCheaper: false })
  })

  test('a cache that often lapses between prompts makes the smaller context pay back sooner', () => {
    // Half the later prompts write the context again: 200k at $10 against 24k.
    expect(advise({ ...base, requestsPerPrompt: 1, lapseChance: 0.5 })).toMatchObject({ paybackPrompts: 2, isCheaper: true })
  })

  test('the slip point learned replaces 150k, and a prompt before it counts at the usual growth', () => {
    const slow = { ...base, requestsPerPrompt: 1 }

    expect(advise({ ...slow, slip: { tokens: 250_000 } })).toMatchObject({ isLong: false, isNearing: false, isSuggested: false })
    expect(advise({ ...slow, slip: { tokens: 250_000 }, growthPerPrompt: 60_000 })).toMatchObject({
      isLong: false,
      isNearing: true,
      slipTokens: 250_000,
      isSlipLearned: true,
      isSuggested: true,
    })
    expect(advise({ ...slow, slip: { tokens: 175_000 } })).toMatchObject({ isLong: true, isSlipLearned: true })
    expect(advise({ ...slow, slip: 'none', growthPerPrompt: 60_000 })).toMatchObject({ isLong: false, isNearing: false, isSuggested: false })
    expect(advise(slow)).toMatchObject({ isLong: true, slipTokens: 150_000, isSlipLearned: false })
  })

  test('a 5-minute cache writes for less, which shortens the payback', () => {
    const hour = advise({ ...base, contextTokens: 60_000 })
    const fiveMinutes = advise({ ...base, contextTokens: 60_000, ttlMs: 300_000 })

    expect(fiveMinutes?.newUsd).toBeLessThan(hour?.newUsd ?? 0)
  })
})

const row = (n: number, requests: number | undefined, context?: number): CostRow => ({
  n,
  label: '',
  tokens: { input: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, answer: 0 },
  subagentTokens: 0,
  parts: { input: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, answer: 0 },
  subagentUsd: 0,
  unattributedUsd: 0,
  overUsd: 0,
  requests,
  ...(context === undefined ? {} : { context: { tokens: context, window: 1_000_000 } }),
})

describe('adviceFor', () => {
  const NOW = 10_000_000
  const facts: SessionFacts = {
    rows: [row(1, 6, 150_000), row(2, 10, 200_000)],
    preloaded: { tokens: 23_000, window: 1_000_000, parts: [] },
    cache: { expiresAt: NOW + 60_000, ttlMs: ONE_HOUR, now: NOW, cachedTokens: 200_000, isTtlKnown: true, model: 'claude-opus-5' },
    handoff: null,
    promptNo: 2,
    now: NOW,
  }

  test('from the latest context, the mean requests a prompt and the cache as it stands', () => {
    expect(requestsPerPrompt(facts.rows)).toBe(8)
    expect(adviceFor(facts)).toMatchObject({ contextTokens: 200_000, freshTokens: 24_000, isCold: false, hasHandoff: false, isSuggested: true })
    expect(adviceFor({ ...facts, now: NOW + 60_000 })?.isCold).toBe(true)
    expect(adviceFor({ ...facts, assumeCold: true })?.isCold).toBe(true)
  })

  test('a handoff counts while no prompt has been answered since', () => {
    const handoff = { promptNo: 2, path: '/log/handoffs/s.md', tokens: 700, at: NOW, isAuto: false }

    expect(isFresh(handoff, 2)).toBe(true)
    expect(isFresh(handoff, 3)).toBe(false)
    expect(isFresh(null, 2)).toBe(false)
    expect(adviceFor({ ...facts, handoff })).toMatchObject({ hasHandoff: true, freshTokens: 23_700 })
    expect(adviceFor({ ...facts, handoff, promptNo: 3 })).toMatchObject({ hasHandoff: false, freshTokens: 24_000 })
  })

  test('nothing is guessed: no advice until the context, the preloaded part, the model and the lifetime are known', () => {
    expect(adviceFor({ ...facts, rows: [row(1, 6)] })).toBeUndefined()
    expect(adviceFor({ ...facts, preloaded: null })).toBeUndefined()
    expect(adviceFor({ ...facts, cache: { ...facts.cache, model: undefined } })).toBeUndefined()
    expect(adviceFor({ ...facts, cache: { ...facts.cache, isTtlKnown: undefined } })).toBeUndefined()
  })

  test('a handoff before the lapse is worth it when a new chat would start at least 30k smaller', () => {
    // Judged on cost only: a long context alone spends no request unasked.
    expect(isHandoffWorthIt(facts)).toBe(true)
    // 50k here against 24k there: not enough to spend a request on.
    expect(isHandoffWorthIt({ ...facts, rows: [row(1, 6, 50_000)] })).toBe(false)
    expect(isHandoffWorthIt({ ...facts, preloaded: null })).toBe(false)
  })

  test('until this session has three prompts, the history speaks for it', () => {
    const profile = { sessions: 6, requestsPerPrompt: 2, growthPerPrompt: 60_000, rebuildTokens: 10_000, gaps: [], lengths: [], slip: { tokens: 250_000 } }
    const advice = adviceFor({ ...facts, profile })

    // Two requests a prompt, as the history says, take 3 prompts to pay back: not cheaper.
    expect(advice).toMatchObject({ freshTokens: 34_000, paybackPrompts: 3, isCheaper: false, isNearing: true })
    // With three prompts of its own, this session's 8 requests count.
    expect(adviceFor({ ...facts, profile, rows: [row(1, 6, 100_000), ...facts.rows] })).toMatchObject({ paybackPrompts: 1, isCheaper: true })
  })

  test('prompts that do not say how many requests they took are left out of the mean', () => {
    expect(requestsPerPrompt([row(1, undefined), row(2, 4)])).toBe(4)
    expect(requestsPerPrompt([])).toBe(4)
  })
})

describe('adviceLine', () => {
  const long = advise(base)
  const advice = long && { ...long, isLong: false }

  test('says what each way costs in context, and when a new chat pays back', () => {
    expect(advice && adviceLine(advice, 100, 18)).toBe(
      'A new chat is likely cheaper: every request here re-reads 200k, a new chat starts at about 24k and pays back within 1 prompt.',
    )
    expect(advice && adviceLine({ ...advice, hasHandoff: true }, 100, 18)).toMatch(/within 1 prompt\. Handoff ready\.$/)
    expect(advice && adviceLine({ ...advice, isCold: true }, 100, 18)).toBe(
      'Cache cold: your next prompt here writes 200k again. A new chat starts at about 24k and pays back within 1 prompt, writing the handoff included.',
    )
    expect(advice && adviceLine({ ...advice, isCold: true, hasHandoff: true }, 100, 18)).toBe(
      'Cache cold: your next prompt here writes 200k again. A new chat from the saved handoff starts at about 24k.',
    )
  })

  test('a long context that is also cheaper says both, where it fits', () => {
    expect(long && adviceLine(long, 100, 18)).toBe(
      'A new chat is likely cheaper, and long contexts lose track of earlier details: every request here re-reads 200k, a new chat starts at about 24k and pays back within 1 prompt.',
    )
    expect(long && adviceLine(long, 80, 18)).toBe(
      'A new chat is likely cheaper: every request here re-reads 200k, a new chat starts at about 24k and pays back within 1 prompt.',
    )
  })

  test('a long context that is not cheaper speaks for the answers', () => {
    const slow = advise({ ...base, requestsPerPrompt: 1 })

    expect(slow && adviceLine(slow, 100, 18)).toBe(
      'Long context (200k): answers may lose track of earlier details. A new chat from a handoff starts at about 24k.',
    )
    expect(slow && adviceLine({ ...slow, hasHandoff: true }, 100, 18)).toMatch(/about 24k\. Handoff ready\.$/)
    expect(slow && adviceLine(slow, 50, 18)).toBe('Long context (200k): answers may lose track. A new chat starts at about 24k.')
    expect(slow && adviceNotice(slow)).toBe(
      'Long context (200k): answers may lose track of earlier details. A new chat starts at about 24k. /token-anatomy handoff writes its first prompt.',
    )
    expect(long && adviceNotice(long)).toMatch(/^A new chat is likely cheaper from here/)
  })

  test('in the person\'s own words where their sessions show where answers slip', () => {
    const slow = { ...base, requestsPerPrompt: 1 }
    const long = advise({ ...slow, slip: { tokens: 175_000 } })
    const nearing = advise({ ...slow, slip: { tokens: 250_000 }, growthPerPrompt: 60_000 })
    const general = advise({ ...slow, contextTokens: 140_000, growthPerPrompt: 20_000 })

    expect(long && adviceLine(long, 100, 18)).toBe(
      'Long context (200k): in your sessions, answers start to slip past about 175k. A new chat from a handoff starts at about 24k.',
    )
    expect(nearing && adviceLine(nearing, 100, 18)).toBe(
      'Context 200k, about a prompt from 250k, where your answers start to slip. A new chat from a handoff starts at about 24k.',
    )
    expect(general && adviceLine(general, 100, 18)).toBe(
      'Context 140k, about a prompt from 150k, where answers may lose track of earlier details. A new chat from a handoff starts at about 24k.',
    )
    expect(nearing && adviceLine(nearing, 50, 18)).toBe('About a prompt from 250k, where your answers slip. A new chat starts at about 24k.')
  })

  test('shortened where it would take more than two rows', () => {
    expect(advice && adviceLine(advice, 50, 18)).toBe('A new chat is likely cheaper: 200k re-read per request here, about 24k there.')
    expect(advice && adviceLine({ ...advice, isCold: true }, 50, 18)).toBe('Cache cold: 200k to write again here, about 24k in a new chat.')
  })
})

describe('the handoff request', () => {
  test('asks for the new chat\'s first message and nothing else', () => {
    expect(HANDOFF_PROMPT).toContain('not a new task from the user')
    expect(HANDOFF_PROMPT).toContain('600 words at most')
    expect(HANDOFF_PROMPT).toContain('Reply with the handoff prompt only')
  })

  test('is saved in the log folder, one file a session', () => {
    expect(handoffPath('/home/me/.claude/token-usage-anatomy', 'abc')).toBe('/home/me/.claude/token-usage-anatomy/handoffs/abc.md')
    expect(textTokens('x'.repeat(4_000))).toBe(1_000)
  })

  test('says why none was written', () => {
    expect(failureText('nothing-to-fork')).toBe('there is no conversation to hand off yet')
    expect(failureText('api-error', 529)).toBe('the request failed (HTTP 529)')
    expect(failureText('api-error', null)).toBe('the request failed')
    expect(failureText('empty-reply')).toBe('the model replied with no text')
    expect(failureText('aborted')).toBe('the request was cut short')
  })
})
