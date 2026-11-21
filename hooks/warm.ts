// Keeping the prompt cache warm while the person is away.
//
// The cache holds the conversation for 5 minutes or 1 hour after the last
// request that read it. Once it lapses, the next prompt writes the whole
// context again, at 12.5 or 20 times what reading it costs. A keep-warm
// request is the main loop's last request sent again with one short
// question after it: it reads the cache, which renews it for another
// lifetime, and adds nothing to the conversation. Pure: no `$`.

import type { Tokens } from './pricing'
import { MIN_CACHE_LOST, cacheLostOf, contextOf } from './steps'
import type { CacheClock } from '../types'

/**
 * What a keep-warm request asks. It names no effort, so nothing ahead of
 * it changes and the cached conversation is read as it stands.
 */
export const WARM_PROMPT =
  'This is an automatic keep-alive request, not a message from the user. You have no tools here. ' +
  'Reply with the single word OK and nothing else, without thinking it over.'

/** Sent this long before the cache lapses: 30 seconds of 5 minutes, a minute of an hour. */
export const warmLeadMs = (ttlMs: number): number => Math.min(60_000, Math.round(ttlMs / 10))

/** Later than this the request may arrive after the cache lapsed and pay to write it all again. */
export const WARM_MARGIN_MS = 5_000

/**
 * The cache is about to lapse and a request sent now would still read it:
 * it holds something, its lifetime is known and not guessed, and it lapses
 * within the lead time but not within the margin.
 */
export function isLapsing(now: number, cache: CacheClock): boolean {
  if (cache.expiresAt === null || cache.isTtlKnown !== true || (cache.cachedTokens ?? 0) < MIN_CACHE_LOST) {
    return false
  }

  const remaining = cache.expiresAt - now

  return remaining >= WARM_MARGIN_MS && remaining <= warmLeadMs(cache.ttlMs)
}

/**
 * Whether to send a keep-warm request now: the cache is about to lapse and
 * the limit of requests since the last prompt is not reached.
 */
export function isWarmDue(now: number, cache: CacheClock, limit: number): boolean {
  return (cache.extends ?? 0) < limit && isLapsing(now, cache)
}

/**
 * The cache clock after any other request that read the cache (a handoff):
 * another lifetime from when it was sent, the renewals' count untouched.
 */
export function readClock(cache: CacheClock, sentAt: number): CacheClock {
  return { ...cache, expiresAt: sentAt + cache.ttlMs, now: sentAt, keptFrom: cache.keptFrom ?? cache.expiresAt ?? sentAt }
}

/**
 * How a keep-warm request went: `extended` when it read what was cached,
 * `missed` when it read less (the cache had lapsed already, or the start
 * of the context had changed, as when an MCP server connects) and paid
 * for the rest afresh, `failed` when no request was answered.
 */
export type WarmOutcome = 'extended' | 'missed' | 'failed'

export function warmOutcome(cachedTokens: number | undefined, tokens: Tokens | undefined): WarmOutcome {
  if (tokens === undefined || contextOf(tokens) === 0) {
    return 'failed'
  }

  return cacheLostOf(cachedTokens, tokens) >= MIN_CACHE_LOST ? 'missed' : 'extended'
}

/** The cache clock after a keep-warm request sent at `sentAt`. */
export function warmedClock(cache: CacheClock, outcome: WarmOutcome, sentAt: number, limit: number): CacheClock {
  const used = cache.extends ?? 0

  if (outcome === 'extended') {
    return { ...cache, expiresAt: sentAt + cache.ttlMs, now: sentAt, extends: used + 1, keptFrom: cache.keptFrom ?? cache.expiresAt ?? sentAt }
  }

  if (outcome === 'missed') {
    // Too late, or the context changed. What such a request writes again
    // does not last (measured: gone 20 minutes later), so what the cache
    // holds is no longer known: no countdown, and nothing more is sent
    // until the next prompt.
    return { ...cache, expiresAt: null, extends: limit, keptFrom: undefined }
  }

  return { ...cache, extends: used + 1 }
}
