# Token Usage Anatomy

A Claude Code mod that shows how every prompt turns into input, output, cache-read and cache-write tokens, so you can get better results with fewer tokens. It tells you when starting a new chat would cost less than carrying on, and writes the prompt that takes your context there. If you turn it on, it also keeps the prompt cache warm while you are away, so coming back does not cost a full rewrite of the context.

**No telemetry, nothing sent to anyone new.** Everything the mod records stays in a folder on your machine, and the viewer page works offline from disk. Out of the box it sends nothing at all. The only requests it can cause are the [handoff request](#carry-on-or-start-a-new-chat), sent when you ask for a handoff, and two things that are off until you turn them on: the [keep-warm request](#keeping-the-cache-warm) and the automatic handoff. Claude Code sends each to the model your session already uses, and each carries nothing but your own conversation and one fixed paragraph.

![The chart above the prompt: one bar per prompt, split into cache writes, input, thinking, answer and subagents, with the requests each prompt took and the cache misses marked in red](assets/screenshots/band-new-tokens.png)

<sub>Screenshots are from a real session; its prompts are replaced with sample text.</sub>

## Why a per-prompt anatomy

Most usage tools give you a total: per day, per session, or a running count in the status line. A total tells you that tokens were spent, not which prompt spent them or why, so it does not change what you type next. This mod takes every prompt apart into what decides its size, and shows it right above the box where you type the next one.

| A total shows | This mod shows | So you can |
| --- | --- | --- |
| One number per day or session | One bar per prompt, labelled with its first words | See which kinds of request are expensive and phrase them differently next time |
| Input and output, added up | New tokens and cache reads apart, each in its own view | Tell a big prompt from a big context. In the session above, 11 prompts added 2.2M new tokens but re-read 38.3M from the cache: the total is mostly the context, re-sent |
| Nothing about requests | The model requests each prompt took | Spot the multiplier. "Implement it across all routes" took 55 requests and re-read its context each time: 14M cache reads. Fewer tool round trips and narrower tool output shrink it |
| Nothing about the cache | A red ✗ with the tokens sent again on each miss, a countdown until the cache goes cold, and, if you turn it on, the cache renewed for you just before it does | Come back after a break without paying to write a large context again |
| A context percentage | What was loaded before you typed (tools, skills, MCP servers, memory) and what fills the window | Turn off the MCP servers and skills you do not use: every request re-sends them |
| Subagents mixed in, or missing | Subagents as their own part, with their own context | See whether handing work to a subagent kept your context small or just cost more |

**Recording costs no tokens.** The mod reads Claude Code's own transcript after each prompt. Its hooks only watch: nothing is added to the conversation, unlike analysis hooks that inject summaries or reminders, which are re-sent with every later request. Two things spend tokens, a few to save many, and both are counted in the open: writing a handoff prompt, and keeping the cache warm. Neither happens unless you ask for it or turn it on.

**Better results, not only fewer tokens.** A context full of stale tool output is slower, more expensive and gives the model more to sift through, and when it fills up, compaction drops detail. Seeing the context grow, and what fills it, tells you when to `/compact`, `/clear` or start a new session before the answers suffer.

**Numbers you can check.** Each request is priced on its own and the total is compared with Claude Code's own cost count; any gap is shown, not hidden (see [How the numbers are made](#how-the-numbers-are-made)).

## Install

```sh
claude plugin marketplace add alexzhaobin/hookworks
claude plugin install token-usage-anatomy@hookworks
```

Or in one step from inside Claude Code (2.1.275 or later):

```
/plugin install token-usage-anatomy --marketplace alexzhaobin/hookworks
```

Start a new session afterwards. The chart appears above the prompt once your first prompt is answered. It runs on macOS, Linux and Windows.

## What you get

### The chart above the prompt

In the terminal and the desktop app, a band above the prompt box draws one bar per prompt, in one of three views:

- **New tokens** (the default): what the prompt added, by type: uncached input, cache writes, thinking and answer, plus subagents' new tokens.
- **Cache read**: the context re-read from the prompt cache. Every model request re-sends the whole conversation, so a prompt with ten tool calls reads its context ten times. This is usually most of the count, at a tenth of the input price, so it has a view of its own.
- **$**: the **API list-price equivalent**, what the tokens would cost at Anthropic's published API prices. Most people use Claude Code on a subscription and are not billed per token; the figure is for comparison.

Under each bar is the number of model requests the prompt took, and a red **✗** with the tokens sent again when the prompt cache missed: a request read less than the one before it had cached, after a pause, a compaction or a change at the start of the context. Below the chart are the context window as it stands now and what was loaded before you typed (system prompt, tools, memory, skills). The title line counts down until the prompt cache goes cold, from the moment the last request was sent.

![The same prompts in the cache read view: the context re-read from the prompt cache, 14M tokens for the prompt that took 55 requests](assets/screenshots/band-cache-read.png)

### Keeping the cache warm

Claude Code keeps your conversation in the prompt cache for 5 minutes or 1 hour after the last request; the mod reads which from the transcript. While it is there, each request reads the context at a tenth of the input price or less. Once it lapses, the next prompt writes the whole context again, at 1.25 times (5-minute cache) or twice (1-hour cache) the input price.

So just before the cache lapses, the mod can have Claude Code send one small request that reads it, which renews it for another lifetime. Turned on, it does this **twice** after your last prompt: a 1-hour cache stays warm for three hours, a 5-minute cache for fifteen minutes. Then, if you have turned the automatic handoff on and a new chat would start much smaller, it uses the cache's last minute to [write a handoff prompt](#carry-on-or-start-a-new-chat), and lets the cache go cold, so a session you forgot stops costing anything.

**It is off until you turn it on**, because it spends tokens on your behalf. There are four ways:

- the chart offers it, with **Turn on** and **No thanks** buttons, each with a number (`1: Turn on`): click one, or type its number into an empty prompt box; after a no it asks again a day later, in whichever session is open then;
- `/token-anatomy keepwarm on` (or a number from 1 to 12 in place of `on`); `/token-anatomy keepwarm off` turns it off again. Either way the choice holds for every session you start afterwards;
- the `keepWarm` setting (see [Settings](#settings));
- its switch on [the viewer page](#the-viewer-page).

While it is off, the first time in a session that a pause costs a rewrite, a short notice says how many tokens were sent again and names the command.

| | 200k-token context on Claude Opus 5, API list prices |
| --- | --- |
| One renewal (reads the cache) | about $0.10 |
| Coming back to a cold cache (writes it again, 1-hour cache) | about $2.00 |

A renewal pays off whenever you come back during the extra time, and is lost when you do not. On a subscription you are not billed per token, but the same tokens count toward your usage limits.

What a renewal is: the main conversation's last request, sent again with one fixed sentence after it asking for the single word "OK". Nothing is added to your conversation, no tool can run, and the reply is discarded. The title line shows `cache warm 58:12 · renewed 1 of 2`; a green **✓** under a bar marks a prompt that read a cache the renewals had kept, with the tokens it did not have to write again. Every renewal is a `keepwarm` row in the log with its tokens and price, and the viewer adds up what they cost and what they spared.

It never sends one:

- for a subagent's cache, only the main conversation's;
- while a prompt is running, where the requests themselves keep the cache warm;
- in a `claude -p` run or any session nobody is looking at;
- after `/model` (the cache belongs to the model that wrote it) or a compaction, until your next prompt;
- before it has read the cache's real lifetime from the transcript, or once the cache has already lapsed, when a request would pay for the whole context;
- after one that read less than was cached (it came too late, or the start of the context had changed), or beyond the limit you set.

For longer breaks, set a higher number, up to `12`.

Measured against the API: a cache entry written at minute 0 and read at minute 50 was still read at minute 70, past its own hour. What a late request had to write again was not found 20 minutes later, which is why a renewal that misses is the last one: the countdown is hidden, since what the cache holds is no longer known, and nothing more is sent until your next prompt.

### Carry on, or start a new chat

Every model request re-sends the whole conversation, so a long conversation is paid for again with each request: read from the cache while it is warm, written to it again once it has lapsed. A new chat starts from what Claude Code loads before the first prompt, plus whatever you tell it. Past a certain size, carrying the old context costs more than starting over.

The mod works out where that point is from the session's own numbers: the context now, what is preloaded, how many requests your prompts take, the cache's state and lifetime, and the model's prices. When a new chat is clearly ahead, the chart says so:

```
A new chat is likely cheaper: every request here re-reads 200k, a new chat starts at about 21k and pays back within 2 prompts. 1: Write handoff
```

and once the cache has gone cold:

```
Cache cold: your next prompt here writes 200k again. A new chat from the saved handoff starts at about 20.1k. 1: Copy handoff
```

Cost is not all of it. A long context can lose track of details in the middle of the conversation. That has no price to work out, so past 400k tokens (or three quarters of a smaller window: 150k in a 200k one) the chart speaks up whatever the cost says, as long as a new chat would start at least 30k tokens smaller. The size is fixed: signs of slipping answers in real sessions rose with a session's length, not its context, so there was nothing reliable to learn ([doc/new-chat-advice.md](doc/new-chat-advice.md)). The hint also comes a prompt early, when the context would pass that size within one prompt at its usual growth, so the handoff is written while the answers are still good:

```
Long context (420k): long contexts can lose track of earlier details. A new chat from a handoff starts at about 21k. 1: Write handoff
```

Where a new chat is cheaper as well, the cost hint says both, if it fits.

**Learned from your own sessions.** When a session starts, the mod reads your past sessions, sums each one up once in `history.json`, and uses what they show in place of general assumptions, each figure only once enough history stands behind it. It reads Claude Code's own transcripts, which hold every session on the computer, so a new install learns from the history already there; for a session whose transcript is gone, it reads the mod's own log instead. The first run reads them all, newest first, in the background (about a minute and a half for 4 GB of transcripts), saving as it goes; after that only new or changed sessions are read. Only one session at a time does the reading:

| Figure | From | Needs |
|---|---|---|
| What a new chat reads back | How much a new chat's context grows in its first prompt beyond a usual prompt's growth (from a transcript, what was preloaded is taken as the first request's context): from chats started with a handoff once there are five, else from every new chat. It is added to where a new chat starts | 5 sessions |
| Requests per prompt | This session's own average once it has three prompts; before that, your history's | 20 prompts |
| The chance the cache lapses | How often you have been away between prompts for longer than the cache lives (with keep-warm on, with its renewals). Each later prompt then writes the context again, which a smaller context makes cheaper | 20 gaps |
| Prompts to come | How many more prompts sessions that got this far went on for. A payback after the session would likely have ended is no saving | 5 longer sessions |
| Growth per prompt | This session's own median growth once it has three prompts, else your history's. It decides when the context is a prompt from counting as long | 20 prompts |

Each prompt also gets its signs of a slipping answer counted (a file read again unchanged, a correction, an interrupt), kept for study but not used by the hint. Only the verdicts are kept: whether a prompt was a correction, never its text, and how many reads were repeats, never the files. A turn you did not type (a message from another session, a background task's notice) counts as a prompt, as the chart counts it, but its text is not read.

In VS Code and the mobile apps, where no chart is drawn above the prompt, the same hint is a notice, once a session.

**`/token-anatomy handoff`** (or the button) writes the new chat's first prompt for you. One request goes over the conversation, read from the cache, and asks the model for a self-contained prompt of at most 600 words: the goal, the state of the work, the decisions and their reasons, the files and commands that matter, and what to do next. It is copied to the clipboard and saved as `handoffs/<session>.md` in the log folder. Start a new chat and paste it. Asked again before your next prompt, the command hands you the saved one and sends nothing.

**Before the cache lapses for good**, the mod can write the handoff itself, in the cache's last minute, provided a new chat would start at least 30k tokens smaller and be clearly cheaper. A long context alone is no reason to send it. With keep-warm off that is the end of the cache's first lifetime; with keep-warm on, it comes after the renewals are used up. Reading a warm cache costs a tenth of the input price or less; once the cache is cold, the same request would cost as much as carrying on. So this is the last moment a handoff is cheap, and it is what makes the new chat the cheap way back after a long break. It is one request, once after each prompt: for a 200k-token context on Claude Opus 5, about $0.15 at API list prices, against $2.00 to write that context again. The clipboard is left alone and nothing is announced; the chart offers the saved handoff when you return. Like a renewal, it is never sent while a prompt runs, in a session nobody is looking at, or after `/model`.

**This is off until you turn it on**, like keep-warm and in the same four ways: the chart offers it, with **Turn on** and **No thanks** buttons, in a session where it would pay (while the keep-warm offer is not showing, so there is one question at a time), and again a day after a no; `/token-anatomy autohandoff on` and `off`; the `autoHandoff` setting; or its switch on the viewer page.

What the hint leaves out: what the old conversation knows that 600 words do not carry, and, until your history shows it, how much the new chat will have to read again (files, mostly). So it speaks up only when the gap is wide: a payback within two prompts, or a context past (or a prompt from) where it counts as long, and in either case a context at least 30k tokens smaller. It is a prompt to consider, not a rule.

How the hint decides, the formulas and every threshold: [doc/new-chat-advice.md](doc/new-chat-advice.md).

### Chats from before the mod, and chats opened again

**A chat opened again** (`claude --resume`, `claude --continue`) gets its bars back above the prompt, drawn from the log, and its prompts carry on from the number they stopped at. The next request's cache miss is told from what the last request before had left cached, so a chat picked up the next day shows what it sent again.

**A chat from before the mod was installed** is rebuilt from Claude Code's own transcript, which holds every request's token counts, model, cache writes and time. When you open such a chat again, its prompts are in the chart at once. Every other past chat is rebuilt in the background when a session starts, in the same reading the new-chat hint learns from, so the viewer shows the history from before the install too. A transcript written to in the last hour is left alone, since its session may be running, and each transcript is rebuilt once.

A rebuilt prompt is marked: a line under the bars names them, the viewer draws them fainter, lists them as `transcript` in its table and says so in its notes. Its tokens and its list-price cost are each request's, priced as any other. It lacks what only the mod sees as it happens: the check against Claude Code's own cost count (so nothing is "unattributed"), tool result sizes, snapshots of the context window, and thinking where the API did not report it.

The mod's own rows always win. A prompt the log holds is never rebuilt, and neither is a turn the mod was running for and did not write (a message from another session answered in one line, say): its cost is already in the next row, as "unattributed", and a rebuilt row would count it twice.

### The viewer page

`viewer.html` sits in the log folder and opens in any browser, offline. It reads the whole history:

![The viewer page: totals, plain-language findings and new tokens per prompt with cache misses marked](assets/screenshots/viewer-overview.png)

- A **Settings** button in the header: keep-warm and the automatic handoff, each on or off, with a switch (below).
- Totals, then **What stands out**: plain-language findings computed from your rows, such as a cold cache and what writing it again cost, one prompt doing most of the work, or tool results filling the context. A finding appears only when the rows support it.
- New tokens per prompt, the running total, each type on its own scale, the context size at every model request, what fills the context window, tool results, subagents and the cache hit rate, in all three views. A red **✗** under a bar marks a cache miss; hover the bar for what it cost and why (the idle time, or a compaction). Misses are found from each prompt's request list, so logs from earlier versions are marked too.
- Every prompt and every model request in tables, and notes on how each figure was measured or estimated.
- Charts work from the keyboard (one Tab stop each, arrow keys between columns, Escape closes the tooltip) and follow your light or dark theme.

You can also open or drop `.jsonl` logs on the page, from another machine for example.

![The context size at every model request, dropping at a compaction, and what fills the context window](assets/screenshots/viewer-context.png)

**The Settings button** in the page's header opens a panel with two switches, which turn keep-warm and the automatic handoff on or off for every Claude Code session on the machine. A page opened from disk cannot reach Claude Code, so a switch writes what you asked for to `settings-request.json` in the log folder, and each open session reads that within a few seconds and says so in a notice; with no session open, the next one that starts takes it. The first time, the browser asks you to choose the page's own folder and to allow edits (the page shows the path and copies it for the dialog); on later visits it asks only to confirm. This needs Chrome or Edge. In other browsers the switch copies the command to run in Claude Code instead.

![The viewer's Settings panel, opened from the header: keep-warm on and the automatic handoff off, each with a button to change it](assets/screenshots/viewer-settings.png)

### `/token-anatomy`

| Command | What it does |
| --- | --- |
| `/token-anatomy` | Shows or hides the chart |
| `/token-anatomy show`, `hide` | Sets it. In VS Code and the mobile apps, which draw no band, `show` opens the chart in a pane |
| `/token-anatomy open` | Prints the link to `viewer.html` for this session |
| `/token-anatomy handoff` | Writes the first prompt of a new chat from this conversation, with one model request, copies it to the clipboard and saves it in the log folder (see [Carry on, or start a new chat](#carry-on-or-start-a-new-chat)) |
| `/token-anatomy autohandoff` | Says whether the automatic handoff is on. `autohandoff on` or `autohandoff off` changes it, for this session and every one started afterwards |
| `/token-anatomy keepwarm` | Says whether [keep-warm](#keeping-the-cache-warm) is on. `keepwarm on`, `keepwarm off` or `keepwarm 5` changes it, for this session and every one started afterwards |

## Settings

Set these with `/plugin` in Claude Code, or `claude plugin configure token-usage-anatomy@hookworks` in a shell. They take effect in the next session.

| Setting | Default | What it does |
| --- | --- | --- |
| `keepWarm` | 0 (off) | How many times to renew the prompt cache after your last prompt, each with one small request just before it lapses. The offer in the chart and `/token-anatomy keepwarm on` set it to 2; the most is 12 |
| `autoHandoff` | off | Write a handoff prompt, with one request, just before the cache lapses for good, when a new chat would start at least 30k tokens smaller. The offer in the chart and `/token-anatomy autohandoff on` turn it on. Off, a handoff is written only when you ask |
| `recordRequests` | off | Also writes one row per model request, subagents' included |
| `includePromptText` | on | Stores the first 2,000 characters of each prompt in its row, so the viewer can label prompts. Off, prompts are shown by number and no prompt text is written anywhere |
| `logDir` | empty | The log folder. Empty means `~/.claude/token-usage-anatomy/` |

## What it reads, writes and runs

**Reads**

- Claude Code's session transcripts under `~/.claude/projects/` (or `CLAUDE_CONFIG_DIR`), including subagents' transcripts and their `.meta.json` files (agent type and description). It takes only each model response's token counts, model and request ID, and the session title. Tool results are measured by size, never stored.
- For the new-chat hint, every past session's transcript, once: each response's token counts and time, which files Read, Edit, Write and the like named, when each turn started and who started it, interrupts, compactions, and the text of prompts you typed, to tell a correction or a pasted handoff. What it keeps is in `history.json` (below): numbers only, no text and no file names.
- From the same reading, for the prompts a session's log lacks (see [above](#chats-from-before-the-mod-and-chats-opened-again)): each response's model, thinking tokens, cache write split, speed and where it ran, and its subagents' transcripts. A rebuilt prompt's row holds the first 2,000 characters of a prompt you typed, as any row does, unless `includePromptText` is off.
- Claude Code's own figures for the session: its cost count, and the context window by category as `/context` shows it.
- Your theme, for the chart's colours: the `theme` setting, a custom theme's file under `~/.claude/themes/`, and for the `auto` theme the `COLORFGBG` variable, then the system setting (below).
- The environment variables `HOME`, `USERPROFILE`, `OS` and `CLAUDE_CONFIG_DIR`, to find these folders.

**Writes**, only inside the log folder:

| File | Contents |
| --- | --- |
| `<session>.jsonl` | One JSON row per prompt (and per request, if `recordRequests` is on), plus context snapshots, compactions, keep-warm requests, the session title and a mark each time the mod starts over the session. A prompt rebuilt from the transcript carries `"source": "transcript"`. A session rebuilt long after it ran gets its file then. A new file, `<session>.2.jsonl`, `.3.jsonl` and so on, starts before one would pass 2 MiB |
| `data/<session>.js` | The same rows for the viewer, which cannot read `.jsonl` files from disk. Text is escaped so no prompt can break the page |
| `usage-index.js` | The list of sessions, newest first |
| `pricing.js` | The price table the rows were priced with |
| `viewer.html` | A copy of `assets/viewer.html`, refreshed when a session starts |
| `settings.js` | Whether keep-warm and the automatic handoff are on, for the viewer's switches to show |
| `history.json` | One short summary per past session, for the new-chat hint to learn from: per prompt its context size, requests, the gap before it and its count of slip signs. Rebuilt from the transcripts and logs if deleted |
| `handoffs/<session>.md` | The handoff prompt for a new chat, once one is written: a summary of your conversation in the model's words, replaced each time. Written on `/token-anatomy handoff`, its button, and by the automatic handoff once you have turned that on |

The viewer page itself writes one file there, `settings-request.json`, and only when you press one of its switches: the setting, the value asked for and the time. The mod reads it and nothing else acts on it. The page also asks the browser to remember the folder you chose, so a later visit needs no dialog.

It also keeps session titles in Claude Code's per-plugin store, so the viewer can name sessions, when each session rebuilt from its transcript last ran, so the viewer lists it by that date, and when you last answered each of the two offers, so each waits a day before it asks again, and the time of the last request it took from the viewer's switches, so no session takes one twice. Turning keep-warm or the automatic handoff on or off from the chart or a command changes its setting where Claude Code lists it in `/config`; where it does not, the choice is kept in the same store.

**Runs**, always with paths passed as arguments, never pasted into a command:

- `scripts/io.sh` with `sh` (macOS, Linux) or `scripts/io.ps1` with PowerShell (Windows), to append rows to the log, to read transcripts larger than 4 MiB, and to digest past transcripts larger than that for the new-chat hint and for rebuilding the prompts a log lacks.
- For the `auto` theme only: `defaults read -g AppleInterfaceStyle` (macOS), `gsettings get org.gnome.desktop.interface color-scheme` (GNOME) or `reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize /v AppsUseLightTheme` (Windows).

**Sends**, through Claude Code's own connection to the model the session already uses (`$.model.fork`), each holding what your last request held plus one fixed paragraph:

- the keep-warm request described [above](#keeping-the-cache-warm), only once you have turned keep-warm on. The mod reads only the token counts of the reply;
- the handoff request, when you run `/token-anatomy handoff` or press its button, and, only once you have turned the automatic handoff on, once before the cache lapses for good. The reply is the handoff prompt: it goes to the file above and, when you asked, to your clipboard.

**Never**: no network requests of its own, no telemetry, nothing sent to any other service, nothing written outside the log folder, no tool output or file contents stored. If anything in the mod fails, it notes the error in Claude Code's debug log and the session carries on.

## How the numbers are made

- **Tokens** come from the transcript, request by request, matched to the hooks' own counts. Claude Code writes up to three transcript lines for one streamed request; each request is counted once.
- **Thinking** tokens are the API's own count where it reports one. Where it does not, they are estimated from the share of thinking text, and the viewer marks them "(est.)".
- **Dollars** are priced per request from [`hooks/prices.ts`](hooks/prices.ts), a dated table copied from [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing): 5-minute and 1-hour cache writes, long-prompt rates, fast mode and US-only inference included. The band and viewer show the table's date.
- **Keep-warm and handoff requests** are priced like any other request and kept out of the prompts' bars: each has its own row, and the next prompt's row carries their count and price (`keepWarmRequests`, `keepWarmCostUsd`, `handoffCostUsd`). A handoff's row holds the request's tokens and the prompt's length, never its text.
- **The new-chat hint** compares only what the context costs each way, since the work itself costs the same. Carrying on: the next request reads the context (or writes it again, if the cache is cold), and so does every request after. A new chat: the handoff request (a read of this context and about 2,000 output tokens; nothing if one is saved), then a first write of what is preloaded plus the handoff plus what a new chat reads back, then reads of that. The first request of each later prompt, both ways, writes its context again with the learned chance of a lapse. The payback is the number of prompts, at the average requests per prompt, until the second total is the smaller, and it must come within the prompts a session like this one usually still has to come. Past where a context counts as long, or a prompt from it, it is shown whatever the payback, for the answers' sake. Growth is left out of the cost: both chats grow by the same work. It is shown only once the context, the preloaded part, the model and the cache's lifetime are all known.
- **Unattributed**: after each prompt the mod compares its total with Claude Code's own cost count. A shortfall (from background calls that leave no transcript entry, for example) is drawn as "unattributed"; an excess is noted. Neither is hidden.
- **Rebuilt prompts** take every figure from the transcript: the same token counts, cache write split, speed and model a recorded prompt is enriched with, priced the same way, and each subagent request under the prompt that was the latest when it was answered. The viewer numbers a session's prompts in the order they were sent, whatever order their rows were written in, and where a rebuilt row and a recorded one list the same request, it counts the recorded one.

## Uninstall

```sh
claude plugin uninstall token-usage-anatomy@hookworks
```

The log folder is yours to keep or delete: `~/.claude/token-usage-anatomy/` unless you set `logDir`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for running the checks, the log format contract and how to propose a change. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

MIT, see [LICENSE](LICENSE).
