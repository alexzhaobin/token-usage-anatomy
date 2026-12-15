# The new-chat hint: cost, answer quality, and learning from your sessions

The chart tells you when to start a new chat instead of carrying on. This note covers how it decides and why. The README's [Carry on, or start a new chat](../README.md#carry-on-or-start-a-new-chat) covers how to use it.

It decides on two grounds:

1. **Cost.** Every model request sends the whole conversation again. Past a certain size, carrying the old context costs more than starting over from a short handoff prompt.
2. **Answer quality.** A long context can lose track of details from earlier in the conversation. That has no price, so it is judged separately from cost, at a fixed size.

The cost side uses figures learned from your own past sessions where there is enough history, and fixed defaults until then.

## 1. Cost: carry on or start over

The hint compares only what the context costs each way, because the work itself costs the same in either chat.

- **Carrying on:** every request reads the context from the cache, or writes it again if the cache has lapsed.
- **A new chat:** one request writes the handoff (it reads this context and writes about 2,000 output tokens). The new chat then writes a smaller context once and reads it after that.

The new chat starts at:

```
fresh = preloaded + handoff + rebuild
```

- **preloaded:** what Claude Code loads before the first prompt.
- **handoff:** the handoff prompt, about 1k tokens, or the size of the saved one.
- **rebuild:** what a new chat reads back in its first prompt (files, mostly). This is learned from your sessions; it is 0 until there is enough history.

Each prompt saves on every request:

```
savedRead    = context × read price − fresh × read price
savedWrite   = context × write price − fresh × write price
savedPrompt  = (requests − 1) × savedRead + lapse × savedWrite + (1 − lapse) × savedRead
```

`lapse` is the chance the cache lapses before the next prompt. When it does, that prompt's first request writes the whole context again, and a smaller context costs less to write.

The **payback** is the number of prompts until a new chat has cost less in total, its up-front cost included. The cost hint shows only when all of these hold:

- the payback comes within 2 prompts;
- the new chat starts at least 30k tokens smaller, which leaves room for what 600 words of handoff cannot carry;
- the payback comes within the prompts a session like this one usually still has to come.

**Growth is left out of the cost.** The context grows with each prompt, but both chats grow by the same work, so growth cancels out of the comparison. It is used for answer quality instead (below).

## 2. Answer quality: a long context

A long context can lose track of details in the middle of the conversation. That has no price to work out, so past a fixed size the hint speaks up whatever the cost says, as long as the new chat would start at least 30k tokens smaller. The size depends on the context window: 400k tokens, or three quarters of a smaller window (150k in a 200k window). It reads "Long context (450k): long contexts can lose track of earlier details."

The hint also comes **a prompt early**: when the context plus one prompt's usual growth would pass that size. That way the handoff is written while the answers are still good.

If a new chat is also cheaper, the hint says both, if the text fits.

The automatic handoff, which sends a request without being asked, is still decided by cost alone. A long context is no reason to spend tokens unasked.

### Why the size is fixed, not learned

An earlier version learned the size from your own sessions: where prompts with a slip sign became clearly more common. Each prompt row still counts the signs:

| Sign | Log field | Counted when |
|---|---|---|
| Repeat read | `repeatReads` | The main conversation reads a file (same path and part) that it read before in this session, and no Edit, MultiEdit, Write or NotebookEdit has changed it since. A compaction starts the count over |
| Correction | `isCorrection` | The prompt opens with a no ("no", "nope", "wrong", "that's not…", "still failing…", "why did you…") or says something was forgotten, missed or ignored ("you forgot…", "as I said…") |
| Interrupt | `reason: "aborted"` | You stopped the answer |

Only the verdicts are kept: never the prompt's text, and never the file names.

Tested on a real history of nearly 3,000 prompts, the signs did not measure answer quality:

- **Repeat reads were most of the signs, and almost all were quick re-checks.** Nine in ten re-read a file read within the last 25k tokens, to check it before an edit, not because it had drifted out of reach.
- **They rose with a session's length, not its context.** Fitted on both (logistic regression), the prompt number explained the rise and the context size added nothing. A compaction shrinks the context but not the session's length, which is what tells the two apart.
- **Corrections and interrupts, the closer signs of a worse answer, did not rise with context at all,** up to and past 500k. They were too few to rule out a small rise.
- **Neither the 25k bands nor a logistic regression on context size predicted the signs in sessions held out from the fit** better than one rate for every prompt.

So a learned size would have followed session length, not quality. The fixed size stays because long contexts can lose detail in general; 400k keeps it from showing on most prompts of a 1M window. The signs are still counted, and kept in `history.json`, so the question can be asked again once enough corrections build up.

Tool errors were checked as a sign too and left out: most are failing tests and commands, not lost track.

## 3. What is learned from your sessions

When a session starts, the mod reads your past sessions and sums up each one once in `history.json`. It reads a session again only when it changes. The current session is left out, since its own rows speak for it. Each figure is used only once enough history stands behind it. Below that, the hint works as before.

### Where the history comes from

1. **Claude Code's transcripts** (`~/.claude/projects/<project>/<session>.jsonl`), which hold every session on the computer, including those from before the mod was installed. A new install therefore learns from day one.
2. **The mod's own log**, only for a session whose transcript is gone (Claude Code deletes old transcripts).

Each transcript is first cut down to a **digest**: one tab-separated line per event of the main conversation, with subagents left out.

| Line | Fields | Event |
|---|---|---|
| `A` | time, request id, input, cache creation, cache read, output | A model response |
| `T` | tool, file path, offset, limit, pages | A Read, Edit, MultiEdit, Write or NotebookEdit call |
| `P` | time, origin, text | A turn starts. The origin is `human` for a prompt you typed, else `peer` (another session), `task_notification` and the like. The text is kept only for a typed prompt |
| `I` | time | An interrupt |
| `C` | time | A compaction |

The digest is then summed up per turn, the same way the chart numbers prompts:

- **Context:** the last request's context.
- **Requests:** the turn's distinct request ids.
- **Gap:** the time from the last response before the turn to the turn's start.
- **Slip signs:** repeat reads, a correction (typed prompts only) and an interrupt. Kept for study, not used by the hint.

A turn with no response, such as `/model`, is not counted. In a transcript, what was preloaded is taken as the first request's context.

**Cost of reading.** A transcript of 4 MB or less is read whole by the mod itself (`hooks/digest.ts`). A larger one goes through the helper script's `digest` command (`scripts/io.sh` with awk on macOS and Linux, `scripts/io.ps1` on Windows), which streams the file and prints the same lines. `scripts/check-reader.mjs` holds both helpers to the same expected output.

The first run reads every transcript in the background, newest first, and saves `history.json` after each large one, so an interrupted run keeps its progress. On a test machine that was 117 transcripts, 3.8 GB, in about 90 seconds. Later runs read only new or changed transcripts. While one session is reading (it notes the time in the plugin store, good for 30 minutes), another session started meanwhile learns from what is already saved and reads nothing.

Checked against the mod's own logs for sessions that have both, the digest gives the same requests and context sizes, and the same prompt counts wherever the mod logged the whole session.

### The figures

| Figure | How it is learned | Needs | Used for |
|---|---|---|---|
| Requests per prompt | The mean over past prompts. This session's own mean takes over once it has 3 prompts | 20 prompts | How many reads each prompt costs |
| Rebuild | The median growth of a new chat's context in its first prompt, minus one prompt's usual growth. Taken from chats started with a handoff once there are 5 of them, else from every new chat | 5 sessions | Where a new chat starts |
| Lapse chance | The share of past gaps between prompts longer than the cache lives: its lifetime × (1 + keep-warm renewals) | 20 gaps | The cost of later prompts |
| Prompts to come | The median of how many more prompts past sessions that reached this prompt went on for | 5 longer sessions | Cutting off a payback that comes too late |
| Growth per prompt | The median growth from one prompt to the next, with compactions left out. This session's own takes over once it has 3 prompts | 20 prompts | The "a prompt early" quality hint |

A chat counts as **started from a handoff** (`fromHandoff` on its first prompt row) when its first prompt contains the opening 200 characters of one of the 30 most recent saved handoffs, whitespace aside.

## Where it lives

| File | What |
|---|---|
| `hooks/advice.ts` | The comparison, the hint's words and the notice |
| `hooks/profile.ts` | Summing up log rows, learning the figures, and the correction and handoff checks |
| `hooks/digest.ts` | Cutting a transcript down to a digest, and summing a digest up per turn |
| `scripts/io.sh`, `scripts/io.ps1` | The `digest` command for transcripts over 4 MB |
| `hooks/recorder.ts` | Counting repeat reads, marking corrections and handoff starts, and reading transcripts and logs into `history.json` at session start |
| `hooks/rows.ts` | The new log fields: `repeatReads`, `isCorrection`, `fromHandoff` |
| `tests/advice.test.ts`, `tests/profile.test.ts`, `tests/digest.test.ts`, `tests/recorder.test.ts` | Worked examples of each rule |
| `tests/fixtures/digest.ts` | A synthetic transcript with every case and trap, and the digest expected from it |

## Defaults and limits

| Constant | Value | Where |
|---|---|---|
| Payback within | 2 prompts | `SUGGEST_WITHIN` |
| New chat smaller by at least | 30k tokens | `MIN_SAVED_TOKENS` |
| Long context from | 400k tokens, or 75% of a smaller window | `LONG_CONTEXT_TOKENS`, `LONG_CONTEXT_SHARE` |
| Session's own prompts before its figures replace history's | 3 | `OWN_PROMPTS` |
| Requests per prompt before this session or history says | 4 | `REQUESTS_PER_PROMPT` |
| Handoff size before one is written | 1k tokens | `HANDOFF_TOKENS` |

What the hint still cannot know is what the old conversation holds that a 600-word handoff does not carry. That is why it speaks up only when the gap is wide. It is a prompt to consider, not a rule.
