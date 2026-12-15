# Changelog

All notable changes to this mod are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.6.0] - 2026-12-15

### Changed

- The chart's hint and offer buttons carry a number and are drawn `1: Write handoff`, `2: Turn on`, `3: No thanks`: typing the number into an empty prompt box presses the button, so they can be answered in a terminal that reports no clicks. A click still works. The numbers count on in the order the buttons are drawn, so no two share one. While one shows, that digit typed first into an empty prompt box answers the button and is not typed.

## [0.5.0] - 2026-12-15

### Added

- A chat opened again (`claude --resume`, `--continue`) gets its bars back above the prompt, drawn from the log, and its prompts carry on from the number they stopped at. The first request's cache miss is told from what the last request before had left cached.
- A chat from before the mod was installed is rebuilt from Claude Code's transcript: at once when you open it again, and in the background at session start for every other past chat (in the reading the new-chat hint already does, once a transcript has been quiet for an hour), so the viewer shows the history from before the install. A rebuilt prompt holds each request's tokens, model, cache write split, speed and list-price cost, and its subagents'; it is marked `"source": "transcript"`, named under the bars, drawn fainter in the viewer, and lacks what only the mod sees as it happens (the check against Claude Code's cost count, tool result sizes, context snapshots). A prompt the log holds is never rebuilt, and neither is a turn the mod was running for and missed, whose cost the next row already shows as unattributed.
- Log: a `start` row each time the mod starts over a session in a new process. The helpers' `digest` and `assistant` lines gain what rebuilding needs (thinking tokens, the cache write split, speed, inference geo, model, time).

- `scripts/analyse-history.mjs` runs the checks behind the new-chat hint on your own history: cost by context size, and the slip signs by context size and prompt number. `doc/new-chat-advice.md` adds what a real history showed: a bigger context costs more because it is re-read on every request, not because a prompt does more work, and what the quality check cannot rule out.

## [0.4.0] - 2026-12-15

### Added

- The new-chat hint learns from your own sessions: at session start the mod sums up each past session's log once in the new `history.json` and uses, where enough history stands behind each: what a new chat reads back in its first prompt, the requests a prompt takes (until this session has three prompts), the chance the cache lapses between prompts, the prompts a session like this one still has to come, and the context's growth per prompt.
- The learning reads Claude Code's own transcripts, so a new install learns from the history already on the computer; the mod's own log is read only for a session whose transcript is gone. The first run reads them all in the background, newest first, saving as it goes, one session at a time; later runs read only new or changed sessions. Turns you did not type (messages from other sessions, background tasks' notices) count as prompts, as in the chart, but their text is not read. The helpers `io.sh` and `io.ps1` gain a `digest` command for transcripts over 4 MiB.
- Log: prompt rows gain `repeatReads` (reads of a file already read and not changed since), `isCorrection` (the prompt corrects the last answer; the verdict only, never the text) and `fromHandoff` (the first prompt pasted in a saved handoff). The first two are kept for study: tested on a real history, they rose with a session's length, not its context, so the long-context size is fixed rather than learned.
- The quality hint also comes a prompt before a context counts as long, at its usual growth, so the handoff is written while the answers are still good.
- The new-chat hint speaks up for a long context too: from 400k tokens (three quarters of a smaller window: 150k in a 200k one), when a new chat would start at least 30k smaller, the chart says long contexts can lose track of earlier details, whatever the cost works out to. Where a new chat is also cheaper, the cost hint says both, if it fits. Where no chart is drawn, it is the once-a-session notice. The automatic handoff is still decided by cost alone.

### Changed

- Before a session or its history says how many requests a prompt takes, the new-chat hint assumes 4, not 1.

## [0.3.0] - 2026-11-27

### Added

- Keeping the cache warm, off until you turn it on: just before the prompt cache lapses, the mod has Claude Code send one small request that reads it, which renews it for another lifetime, so the next prompt does not write the whole context again. The new `keepWarm` setting takes 0 (off, the default) to 12. Only for the main conversation, never for a subagent, never while a prompt runs, never in a session nobody is looking at, never after `/model` or a compaction, and never once the cache has already lapsed.
- Three ways to turn it on: an offer in the chart with Turn on and No thanks buttons (after a no it asks again a day later), `/token-anatomy keepwarm [on|off|0-12]`, or the setting. The command and the offer change the setting where `/config` lists it, and otherwise keep the choice in the plugin's store for every later session. While it is off, the first pause in a session that costs a rewrite gets a short notice naming the command.
- The countdown shows the renewals (`cache warm 58:12 · renewed 1 of 2`), and a green ✓ under a bar marks a prompt that read a cache the renewals had kept.
- Log: a `keepwarm` row for every renewal, with its tokens, price and outcome (`extended`, `missed` or `failed`). Prompt rows gain `keepWarmRequests`, `keepWarmCacheReadTokens`, `keepWarmCostUsd` and `cacheKeptTokens`. The renewals' price is taken out of "unattributed".
- Viewer: a finding for what the renewals took and what they spared.
- Carry on, or start a new chat: the chart says when a new chat would clearly cost less than carrying on (a payback within two prompts, a context at least 30k tokens smaller), worked out from the context, what is preloaded, the requests a prompt takes, the cache and the model's prices. Where no chart is drawn, it is a notice, once a session.
- `/token-anatomy handoff`, and a button beside the hint: one request over the conversation writes the first prompt of a new chat (600 words at most), which is copied to the clipboard and saved as `handoffs/<session>.md` in the log folder. Asked again before the next prompt, it hands over the saved one.
- An automatic handoff, off until you turn it on: one request in the cache's last minute writes the handoff, when a new chat would start at least 30k tokens smaller. That is the end of the cache's first lifetime, or with keep-warm on, once the renewals are used up. Turned on by the new `autoHandoff` setting, by an offer in the chart with Turn on and No thanks (made where it would pay, while the keep-warm offer is not showing, and again a day after a no), or by `/token-anatomy autohandoff [on|off]`.
- Log: a `handoff` row for every handoff request, with its tokens and price and the prompt's length, never its text. Prompt rows gain `handoffCostUsd`. Viewer: a finding for the handoffs written.
- Viewer: a Settings button in the header opens a panel that shows whether keep-warm and the automatic handoff are on, each with a switch. A switch writes `settings-request.json` in the log folder (Chrome and Edge, after you give the page its folder once); every open session takes the request within a few seconds, says so in a notice, and writes the outcome to the new `settings.js`. In other browsers the switch copies the command to run.

### Changed

- The cache countdown runs from when the last request was sent, not from when its answer ended: the cache's lifetime starts when it is read, so after a long answer the old countdown ran late.
- After a compaction the countdown is hidden until the next request, since what the cache held no longer starts the conversation.
- The README no longer says the mod never sends anything: it sends the handoff request when you ask for a handoff and, once you turn them on, the keep-warm request and the automatic handoff, all through Claude Code's own connection to the session's model. Nothing goes anywhere else, and out of the box nothing is sent at all.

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

[Unreleased]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.6.0...HEAD
[0.6.0]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.5.0...token-usage-anatomy--v0.6.0
[0.5.0]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.4.0...token-usage-anatomy--v0.5.0
[0.4.0]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.3.0...token-usage-anatomy--v0.4.0
[0.3.0]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.2.0...token-usage-anatomy--v0.3.0
[0.2.0]: https://github.com/alexzhaobin/token-usage-anatomy/compare/token-usage-anatomy--v0.1.0...token-usage-anatomy--v0.2.0
[0.1.0]: https://github.com/alexzhaobin/token-usage-anatomy/releases/tag/token-usage-anatomy--v0.1.0
