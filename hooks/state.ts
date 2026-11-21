// Constants for the session values. The values themselves are atoms in
// register.tsx (the engine reads each atom off the file that uses it);
// their types are in ../types/index.d.ts.

import type { CacheClock } from '../types'

/** The band keeps at most this many prompts' bars. */
export const MAX_ROWS = 60

export const FIVE_MINUTES = 5 * 60 * 1000
export const ONE_HOUR = 60 * 60 * 1000

/** Before the first request: no expiry, and the shorter lifetime, so it errs cold. */
export const initialCache: CacheClock = { expiresAt: null, ttlMs: FIVE_MINUTES, now: 0 }

/** Keep-warm requests after the last prompt: none until the person turns them on. */
export const DEFAULT_KEEP_WARM = 0
/** How many the offer and `/token-anatomy keepwarm on` turn on. */
export const KEEP_WARM_ON = 2
/** The most the setting allows: a forgotten session stops costing after this many. */
export const MAX_KEEP_WARM = 12
/** An offer that was answered is made again this long after, while what it offers is still off. */
export const OFFER_AGAIN_MS = 24 * ONE_HOUR
