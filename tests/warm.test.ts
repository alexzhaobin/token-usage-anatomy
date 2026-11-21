import { describe, expect, test } from 'claude-code/testing'

import { FIVE_MINUTES, ONE_HOUR } from '../hooks/state'
import { WARM_MARGIN_MS, WARM_PROMPT, isLapsing, isWarmDue, readClock, warmLeadMs, warmOutcome, warmedClock } from '../hooks/warm'
import type { CacheClock } from '../types'

const NOW = 10_000_000

/** A known 1-hour cache of 200k tokens that lapses `leftMs` from now. */
const cache = (leftMs: number, overrides: Partial<CacheClock> = {}): CacheClock => ({
  expiresAt: NOW + leftMs,
  ttlMs: ONE_HOUR,
  now: NOW,
  cachedTokens: 200_000,
  isTtlKnown: true,
  ...overrides,
})

const tokens = (cacheReadTokens: number, cacheCreationTokens = 0) => ({ inputTokens: 30, outputTokens: 4, cacheReadTokens, cacheCreationTokens })

describe('isWarmDue', () => {
  test('in the last minute of an hour, the last 30 seconds of 5 minutes', () => {
    expect(warmLeadMs(ONE_HOUR)).toBe(60_000)
    expect(warmLeadMs(FIVE_MINUTES)).toBe(30_000)
    expect(isWarmDue(NOW, cache(61_000), 2)).toBe(false)
    expect(isWarmDue(NOW, cache(60_000), 2)).toBe(true)
    expect(isWarmDue(NOW, cache(31_000, { ttlMs: FIVE_MINUTES }), 2)).toBe(false)
    expect(isWarmDue(NOW, cache(30_000, { ttlMs: FIVE_MINUTES }), 2)).toBe(true)
  })

  test('not once it may arrive too late: a request after the cache lapsed pays for all of it', () => {
    expect(isWarmDue(NOW, cache(WARM_MARGIN_MS), 2)).toBe(true)
    expect(isWarmDue(NOW, cache(WARM_MARGIN_MS - 1), 2)).toBe(false)
    // A laptop that slept through the expiry wakes to a cold cache.
    expect(isWarmDue(NOW, cache(-600_000), 2)).toBe(false)
  })

  test('not past the limit, and never when the limit is 0', () => {
    expect(isWarmDue(NOW, cache(40_000, { extends: 1 }), 2)).toBe(true)
    expect(isWarmDue(NOW, cache(40_000, { extends: 2 }), 2)).toBe(false)
    expect(isWarmDue(NOW, cache(40_000), 0)).toBe(false)
  })

  test('not on a guessed lifetime, an empty cache or before the first request', () => {
    expect(isWarmDue(NOW, cache(40_000, { isTtlKnown: undefined }), 2)).toBe(false)
    expect(isWarmDue(NOW, cache(40_000, { cachedTokens: 500 }), 2)).toBe(false)
    expect(isWarmDue(NOW, cache(40_000, { cachedTokens: undefined }), 2)).toBe(false)
    expect(isWarmDue(NOW, { expiresAt: null, ttlMs: ONE_HOUR, now: 0, isTtlKnown: true, cachedTokens: 200_000 }, 2)).toBe(false)
  })
})

describe('warmOutcome', () => {
  test('extended when it read what was cached, the short question aside', () => {
    expect(warmOutcome(200_000, tokens(200_000))).toBe('extended')
    expect(warmOutcome(200_000, tokens(200_097, 97))).toBe('extended')
  })

  test('missed when the cache had lapsed, failed when nothing was answered', () => {
    expect(warmOutcome(200_000, tokens(25_000, 175_000))).toBe('missed')
    expect(warmOutcome(200_000, undefined)).toBe('failed')
    // Cut before any response: every count is zero.
    expect(warmOutcome(200_000, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 })).toBe('failed')
  })
})

describe('warmedClock', () => {
  const sentAt = NOW + 5_000

  test('an extension starts another lifetime and remembers when the cache would have gone cold', () => {
    const once = warmedClock(cache(40_000), 'extended', sentAt, 2)

    expect(once).toMatchObject({ expiresAt: sentAt + ONE_HOUR, extends: 1, keptFrom: NOW + 40_000 })
    // A second one keeps the first lapse time.
    expect(warmedClock(once, 'extended', sentAt + ONE_HOUR, 2)).toMatchObject({ extends: 2, keptFrom: NOW + 40_000 })
  })

  test('a miss ends the renewals, and the countdown: what the cache holds is no longer known', () => {
    const missed = warmedClock(cache(40_000, { extends: 1, keptFrom: NOW }), 'missed', sentAt, 2)

    expect(missed).toMatchObject({ expiresAt: null, extends: 2 })
    expect(missed.keptFrom).toBeUndefined()
    expect(isLapsing(sentAt, missed)).toBe(false)
  })

  test('a failure is counted and leaves the clock where it was', () => {
    expect(warmedClock(cache(40_000), 'failed', sentAt, 2)).toMatchObject({ expiresAt: NOW + 40_000, extends: 1 })
  })
})

describe('readClock', () => {
  test('any other request that read the cache renews it, the renewals\' count untouched', () => {
    expect(readClock(cache(40_000, { extends: 2 }), NOW + 5_000)).toMatchObject({ expiresAt: NOW + 5_000 + ONE_HOUR, extends: 2, keptFrom: NOW + 40_000 })
  })
})

describe('the keep-warm question', () => {
  test('says it is not the person, and asks for one word', () => {
    expect(WARM_PROMPT).toContain('not a message from the user')
    expect(WARM_PROMPT).toContain('single word OK')
  })
})
