# Changelog

All notable changes to this mod are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Keeping the cache warm, off until you turn it on: just before the prompt cache lapses, the mod has Claude Code send one small request that reads it, which renews it for another lifetime, so the next prompt does not write the whole context again. The new `keepWarm` setting takes 0 (off, the default) to 12. Only for the main conversation, never for a subagent, never while a prompt runs, never in a session nobody is looking at, never after `/model` or a compaction, and never once the cache has already lapsed.
- Three ways to turn it on: an offer in the chart with Turn on and No thanks buttons (a no is remembered), `/token-anatomy keepwarm [on|off|0-12]`, or the setting. While it is off, the first pause in a session that costs a rewrite gets a short notice naming the command.
- The countdown shows the renewals (`cache warm 58:12 · renewed 1 of 2`), and a green ✓ under a bar marks a prompt that read a cache the renewals had kept.
- Log: a `keepwarm` row for every renewal, with its tokens, price and outcome (`extended`, `missed` or `failed`). Prompt rows gain `keepWarmRequests`, `keepWarmCacheReadTokens`, `keepWarmCostUsd` and `cacheKeptTokens`. The renewals' price is taken out of "unattributed".
- Viewer: a finding for what the renewals took and what they spared.

### Changed

- The cache countdown runs from when the last request was sent, not from when its answer ended: the cache's lifetime starts when it is read, so after a long answer the old countdown ran late.
- After a compaction the countdown is hidden until the next request, since what the cache held no longer starts the conversation.
- The README no longer says the mod never sends anything: once you turn keep-warm on, it causes that one request, through Claude Code's own connection to the session's model. Nothing goes anywhere else.

## [0.2.0] - 2026-11-21

### Added

- Cache misses are marked under the bars, in the band and in the viewer, with the tokens sent again; the viewer's tooltip says why (idle time or compaction). The viewer finds them in logs from earlier versions too.
- Prompt rows: `cacheLostTokens`, the tokens the previous request had cached that missed requests sent again. Request rows get the same field.

### Fixed

- A cache miss was counted only when a request read nothing from the cache, which almost never happens because Claude Code's system prompt stays cached; `cacheMissRequests`, `recachedTokens`, `isCacheMiss` and a subagent's `coldRequests` were nearly always 0. A request now misses when it reads at least 1,024 tokens less than the request before it left cached.

### Changed

- The band's button for the default view reads "new tokens" instead of "new".
- `includePromptText` is now on by default, so the viewer labels prompts by their opening words. Turn it off to keep prompt text out of the log.

## [0.1.0] - 2026-11-09

The first release.

### Added

- Records every prompt to a JSONL log in `~/.claude/token-usage-anatomy/` (schema `token-usage-anatomy/1`): tokens by type (uncached input, cache reads, 5-minute and 1-hour cache writes, thinking, answer), requests, context per request, tools by size, subagents, context snapshots and compactions. Optional rows per model request (`recordRequests`) and prompt text (`includePromptText`), both off by default.
- Tokens read from the session transcript, so thinking tokens, the cache write split, fast mode and US-only inference are counted; each streamed request is counted once.
- The API list-price equivalent from a dated price table (prices as of 2026-11-05), compared with Claude Code's own cost count each prompt; any shortfall shown as "unattributed".
- A chart above the prompt in three views (new tokens, cache reads, API list-price equivalent), with the request count under each bar, the context window now, what was preloaded, and a countdown to a cold cache. Light and dark themes.
- `/token-anatomy [show|hide|open]`; in VS Code and the mobile apps, `show` opens the chart in a pane.
- `viewer.html`: a self-contained, offline page for the whole history, with findings computed from the rows, charts that work from the keyboard, and prompt and request tables.
- Subagents counted per prompt, including runs that start in one prompt and finish in a later one (`starts` and `runs`, shown as a status in the viewer).
- macOS, Linux and Windows support: transcripts past 4 MiB and log appends go through `scripts/io.sh` or `scripts/io.ps1`.
- CI on Ubuntu, macOS and Windows: strict validation, unit tests, the plugin directory's file rules, both transcript readers, and the viewer in headless Chrome.

[Unreleased]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.2.0...HEAD
[0.2.0]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.1.0...token-usage-anatomy--v0.2.0
[0.1.0]: https://github.com/alexzhaobin/token-usage-anatomy/releases/tag/token-usage-anatomy--v0.1.0
