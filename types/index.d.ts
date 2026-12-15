// The type contract of token-usage-anatomy: the session values it keeps in
// `$.state`, under the plugin's own name. Self-contained (no imports), so
// `claude plugin validate` can hold the module's `$.state` keys to it.

/** What a prompt cost, by part, in US dollars (API list-price equivalent). */
export type CostParts = {
  input: number
  cacheRead: number
  cacheWrite: number
  reasoning: number
  answer: number
}

/** The same parts counted in tokens. */
export type TokenParts = {
  /** Uncached input. */
  input: number
  cacheRead: number
  cacheWrite: number
  /** Output spent thinking (reported by the API, or estimated). */
  reasoning: number
  /** The rest of the output: visible text and tool calls. */
  answer: number
}

/** One prompt's bar in the band. */
export type CostRow = {
  /** The prompt's number in the session, from 1. */
  n: number
  /** A short label: the prompt's first words, kept in memory only. */
  label: string
  tokens: TokenParts
  /** Every token the prompt's subagents used, all parts together. */
  subagentTokens: number
  /** The part of subagentTokens read from the cache. Absent on bars an earlier version kept. */
  subagentCacheRead?: number
  parts: CostParts
  subagentUsd: number
  /** What the engine's session cost grew by beyond the mod's own pricing. */
  unattributedUsd: number
  /** What the mod priced above the engine's session cost. */
  overUsd: number
  /**
   * The model requests the prompt took. Each re-sends the whole context, so
   * a prompt's tokens can be many times the context's size. Absent on bars
   * an earlier version kept.
   */
  requests?: number
  /** The context window once the prompt was answered, as the status line counts it. */
  context?: { tokens: number; window: number }
  /**
   * Cache misses in the prompt's own requests: tokens the previous request
   * had cached that had to be sent again. Absent when the cache held.
   */
  cacheLost?: number
  /**
   * Tokens the prompt read from a cache that keep-warm requests had held
   * past its lifetime, where it would otherwise have written them again.
   */
  cacheKept?: number
  /**
   * The bar was rebuilt from Claude Code's transcript: the prompt was sent
   * before the mod was recording. Its tokens and list-price cost are the
   * transcript's; nothing checks them against Claude Code's own cost count.
   */
  isRebuilt?: boolean
}

/** When the prompt cache goes cold, for the countdown. */
export type CacheClock = {
  /** Milliseconds since the epoch; null before the first request. */
  expiresAt: number | null
  /** The cache entry's lifetime as last inferred: 5 minutes or 1 hour. */
  ttlMs: number
  /** The last second the countdown was redrawn at. */
  now: number
  /** What the last main-loop request left in the cache, to tell a miss in the next. */
  cachedTokens?: number
  /** The lifetime was read off the transcript; until then it is a guess, and nothing is spent on it. */
  isTtlKnown?: boolean
  /** The session's model when the main loop last sent a request: a cache is one model's. */
  model?: string
  /** Keep-warm requests sent since the last request of the main loop. */
  extends?: number
  /** When the cache would have gone cold had it not been kept warm; absent until it is. */
  keptFrom?: number
}

/** A handoff prompt the mod has saved: the first message of a new chat. */
export type Handoff = {
  /** The last prompt's number when it was written: stale once another is answered. */
  promptNo: number
  /** The file it is saved in, inside the log folder. */
  path: string
  /** Its size in tokens, estimated from its length. */
  tokens: number
  /** When it was written, in milliseconds since the epoch. */
  at: number
  /** Written before the cache lapsed, not on the person's command. */
  isAuto: boolean
}

/** One category of the context window filled before the first prompt. */
export type PreloadedPart = {
  name: string
  tokens: number
}

/** What the context window holds before anything is typed. */
export type Preloaded = {
  tokens: number
  /** The model's context window, in tokens. */
  window: number
  /** Largest first. */
  parts: PreloadedPart[]
}

declare module 'claude-code' {
  interface PluginState {
    'token-usage-anatomy': {
      /** The last 60 prompts' bars. */
      rows: Shaped<CostRow[]>
      /** The engine's own session cost at the last prompt, in US dollars. */
      sessionUsd: number | null
      /** The last prompt number used; prompts with no usage get none. */
      promptNo: number
      /** The session's transcript file, as Claude Code named it; kept across hot reloads. */
      transcriptPath: string | null
      cache: Shaped<CacheClock>
      preloaded: Shaped<Preloaded | null>
      handoff: Shaped<Handoff | null>
      /** The band is hidden (/token-anatomy hide). */
      isHidden: boolean
      /** The terminal's theme is light. */
      isLight: boolean
      /**
       * Whether the band offers to keep the cache warm: `open` until the
       * person turns it on or says no, and again a day after that answer
       * (its time is kept between sessions).
       */
      offer: 'open' | 'closed'
      /** The same for the offer to write a handoff before the cache lapses. */
      autoOffer: 'open' | 'closed'
      /** What the band's bars measure: new tokens (the default), cache reads alone, or dollars. */
      unit: 'tokens' | 'cacheRead' | 'usd'
    }
  }
}
