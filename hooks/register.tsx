// token-usage-anatomy: the hooks module.
//
// Each hook passes its event on unchanged (`next(e)`) and only watches.
// Every hook catches its own errors: whatever goes wrong in the mod, Claude
// Code carries on as if the mod were not there. The work itself is in
// recorder.ts; this file only connects events to it, and spells out every
// call the mod makes on Claude Code (the ports below), so `claude plugin
// validate` can list them.

import { atom, read, update } from 'claude-code'
import type { PluginOptions, Register } from 'claude-code'

import { adviceFor, isFresh, isHandoffWorthIt } from './advice'
import type { Advice } from './advice'
import { drawBand, viewerHref } from './band'
import type { BandActions, BandView, CacheLeft } from './band'
import { money, tokensShort } from './format'
import { handoffPath } from './handoff'
import { hostFrom } from './io'
import type { Ports } from './ports'
import { PRICES } from './prices'
import { Recorder } from './recorder'
import type { Config, HandoffResult, ToolTarget } from './recorder'
import { REQUEST_EVERY_MS } from './request'
import { DEFAULT_KEEP_WARM, KEEP_WARM_ON, MAX_KEEP_WARM, OFFER_AGAIN_MS, initialCache } from './state'
import type { CharCounts } from './steps'
import type { CacheClock } from '../types'
import {
  customSlug,
  isBuiltInLight,
  isCustomLight,
  lightFromColorFgBg,
  lightFromGnome,
  lightFromMacStyle,
  lightFromWindows,
} from './theme'

// The session values (types in ../types/index.d.ts). They live in this file
// because Claude Code reads each atom off the file that reads or writes it.
const rowsAtom = atom({ plugin: 'token-usage-anatomy', key: 'rows' } as const, [], { shape: 'rows-1' })
const sessionUsdAtom = atom({ plugin: 'token-usage-anatomy', key: 'sessionUsd' } as const, null)
const promptNoAtom = atom({ plugin: 'token-usage-anatomy', key: 'promptNo' } as const, 0)
const transcriptAtom = atom({ plugin: 'token-usage-anatomy', key: 'transcriptPath' } as const, null)
const cacheAtom = atom({ plugin: 'token-usage-anatomy', key: 'cache' } as const, initialCache, { shape: 'cache-1' })
const preloadedAtom = atom({ plugin: 'token-usage-anatomy', key: 'preloaded' } as const, null, {
  shape: 'preloaded-1',
})
const isHiddenAtom = atom({ plugin: 'token-usage-anatomy', key: 'isHidden' } as const, false)
const isLightAtom = atom({ plugin: 'token-usage-anatomy', key: 'isLight' } as const, false)
const unitAtom = atom({ plugin: 'token-usage-anatomy', key: 'unit' } as const, 'tokens')
const offerAtom = atom({ plugin: 'token-usage-anatomy', key: 'offer' } as const, 'open')
const autoOfferAtom = atom({ plugin: 'token-usage-anatomy', key: 'autoOffer' } as const, 'open')
const handoffAtom = atom({ plugin: 'token-usage-anatomy', key: 'handoff' } as const, null, { shape: 'handoff-1' })

/** The pane that holds the chart where a surface draws no band (VS Code, mobile). */
const PANE_ID = 'token-anatomy'

const USAGE = 'Usage: /token-anatomy [show|hide|open|handoff|autohandoff [on|off]|keepwarm [on|off|0-12]]'

const autoHandoffStatus = (isOn: boolean): string =>
  isOn
    ? 'Automatic handoff is on: just before the prompt cache lapses for good, one request writes a handoff prompt for a new chat, when a new chat would start much smaller. /token-anatomy autohandoff off turns it off.'
    : 'Automatic handoff is off. /token-anatomy autohandoff on writes a handoff prompt for a new chat just before the prompt cache lapses for good, with one request, when a new chat would start much smaller.'

/** The hint is drawn only when the saving is clear. */
const suggested = (advice: Advice | undefined): Advice | undefined => (advice?.isSuggested === true ? advice : undefined)

/** What became of a handoff prompt, for the person. */
function handoffText(result: HandoffResult, isCopied: boolean): string {
  if (!result.isWritten) {
    return `No handoff prompt was written: ${result.reason}.`
  }

  return (
    `Handoff prompt ${result.isReused ? 'ready' : 'written'} (about ${tokensShort(result.tokens)} tokens` +
    (result.costUsd > 0 ? `, ${money(result.costUsd)} at API list prices` : '') +
    '). ' +
    (isCopied ? 'It is on the clipboard: start a new chat and paste it. ' : 'Open the file, copy all of it and paste it into a new chat. ') +
    `Saved at ${result.path}`
  )
}

/** A whole number of keep-warm requests within the setting's range. */
const keepWarmCount = (value: number): number => Math.min(MAX_KEEP_WARM, Math.max(0, Math.floor(value)))

const keepWarmStatus = (count: number): string =>
  count > 0
    ? `Keep-warm is on: the prompt cache is renewed up to ${count} ${count === 1 ? 'time' : 'times'} after your last prompt, each time with one small request that reads it. /token-anatomy keepwarm off turns it off.`
    : `Keep-warm is off. /token-anatomy keepwarm on renews the prompt cache up to ${KEEP_WARM_ON} times after your last prompt, each time with one small request that reads it, so coming back does not write the whole context again.`

function configOf(options: PluginOptions): Config {
  return {
    recordRequests: options.recordRequests === true,
    // On unless turned off.
    includePromptText: options.includePromptText !== false,
    logDir: typeof options.logDir === 'string' ? options.logDir.trim() : '',
    // Off unless turned on, whatever keepWarm says.
    autoHandoff: options.autoHandoff === true,
    keepWarm:
      typeof options.keepWarm === 'number' && Number.isFinite(options.keepWarm) ? keepWarmCount(options.keepWarm) : DEFAULT_KEEP_WARM,
  }
}

/** The file a tool call names and the part of it read, to tell a repeat read; kept in memory only. */
function targetOf(e: Record<string, unknown>): ToolTarget | undefined {
  const path = typeof e.file_path === 'string' ? e.file_path : typeof e.notebook_path === 'string' ? e.notebook_path : undefined

  if (path === undefined || path === '') {
    return undefined
  }

  const range = [e.offset, e.limit, e.pages].map(part => (part === undefined ? '' : String(part))).join(':')

  return { path, range }
}

/** The size of a tool's result, never its contents. */
function resultSize(result: { text?: string; result?: unknown }): number {
  if (typeof result.text === 'string') {
    return result.text.length
  }

  try {
    return result.result === undefined ? 0 : (JSON.stringify(result.result)?.length ?? 0)
  } catch {
    return 0
  }
}

/** What the band says of the cache: the time left, and the keep-warm requests used. */
function cacheLeft(cache: CacheClock, now: number, limit: number): CacheLeft | undefined {
  if (cache.expiresAt === null) {
    return undefined
  }

  return {
    remainingMs: cache.expiresAt - now,
    ttlMs: cache.ttlMs,
    ...(limit > 0 && cache.isTtlKnown === true ? { extends: { used: cache.extends ?? 0, limit } } : {}),
  }
}

const failed = (what: string, error: unknown): string => `token-usage-anatomy: ${what}: ${String(error)}`

export const register: Register = (on, options) => {
  const config = configOf(options)
  const recorder = new Recorder(config)
  /** Reads the theme again; set once the session has started. */
  let refreshTheme: (() => Promise<void>) | undefined
  /** `auto` and custom themes can change under us: read again after each prompt. */
  let isThemeLive = false
  /** What the keepWarm setting itself says, whatever the store adds to it. */
  const settingKeepWarm = config.keepWarm
  /**
   * Turns keep-warm on or off and closes the offer: through the keepWarm
   * setting where /config lists it, else in the plugin's own store, which
   * every later session reads. Answers why not when it could not. Set once
   * the session has started.
   */
  let setKeepWarm: ((count: number) => Promise<string | undefined>) | undefined
  /** A no to the offer, kept between sessions. */
  let declineKeepWarm: (() => Promise<void>) | undefined
  /** What the autoHandoff setting itself says, whatever the store adds to it. */
  const settingAutoHandoff = config.autoHandoff
  /** The same two for the automatic handoff. */
  let setAutoHandoff: ((isOn: boolean) => Promise<string | undefined>) | undefined
  let declineAutoHandoff: (() => Promise<void>) | undefined
  /**
   * When each offer is made again: a day after its last answer, 0 for one
   * that is open. From the store, so an answer in one session counts in all.
   */
  const offerDueAt = { keepWarm: 0, autoHandoff: 0 }
  /** Reads the two answers' times again and opens or closes each offer. */
  let refreshOffers: (() => Promise<void>) | undefined
  /**
   * The viewer page's switches: the time of the last request each setting
   * took from the page's file, and of the last look at it.
   */
  const requestSeen = { keepWarm: 0, autoHandoff: 0, checkedAt: 0 }
  /** Takes what the page asked for since, if anything. */
  let applyRequest: (() => Promise<void>) | undefined
  /**
   * Gets the handoff prompt (the saved one, or one request writes it),
   * copies it to the clipboard and answers what happened; with `announce`
   * it says so in a notice too, for a caller that did not wait.
   */
  let startHandoff: ((announce: boolean) => Promise<string>) | undefined

  on('session.start', async ($, e, next) => {
    const started = await next(e)

    try {
      const ports: Ports = {
        now: () => $.clock.now(),
        sleep: ms => $.clock.sleep(ms),
        debug: text => $.ui.log(text, { to: 'debug' }),
        toast: text => $.ui.toast(text, { timeoutMs: 12_000 }),
        fs: {
          readText: path => $.fs.read(path),
          readBase64: async path => (await $.fs.read(path, { as: 'bytes' })).base64,
          write: (path, text) => $.fs.write(path, text),
          list: path => $.fs.list(path),
          exists: path => $.fs.exists(path),
          stat: path => $.fs.stat(path),
        },
        run: (argv, init) => $.process.run(argv, init),
        store: {
          get: key => $.store.get(key),
          set: (key, value) => $.store.set(key, value),
        },
        session: {
          id: () => $.session.id(),
          model: () => $.session.model(),
          usage: () => $.session.usage(),
          breakdown: () => $.session.usage({ breakdown: 'summary' }),
          isAttended: async () => (await $.session.surfaces()).length > 0,
          hasBand: async () => (await $.session.surfaces()).some(surface => surface === 'terminal' || surface === 'desktop'),
        },
        fork: prompt => $.model.fork({ prompt }),
        agents: () => $.agent.list(),
        state: {
          rows: {
            get: () => read($, rowsAtom),
            set: async change => void (await update($, rowsAtom, change)),
          },
          sessionUsd: {
            get: () => read($, sessionUsdAtom),
            set: async change => void (await update($, sessionUsdAtom, change)),
          },
          promptNo: {
            get: () => read($, promptNoAtom),
            set: async change => void (await update($, promptNoAtom, change)),
          },
          transcriptPath: {
            get: () => read($, transcriptAtom),
            set: async change => void (await update($, transcriptAtom, change)),
          },
          cache: {
            get: () => read($, cacheAtom),
            set: async change => void (await update($, cacheAtom, change)),
          },
          preloaded: {
            get: () => read($, preloadedAtom),
            set: async change => void (await update($, preloadedAtom, change)),
          },
          offer: {
            get: () => read($, offerAtom),
            set: async change => void (await update($, offerAtom, change)),
          },
          handoff: {
            get: () => read($, handoffAtom),
            set: async change => void (await update($, handoffAtom, change)),
          },
        },
      }
      const host = hostFrom({
        os: await $.env.get('OS'),
        userProfile: await $.env.get('USERPROFILE'),
        home: await $.env.get('HOME'),
        configDir: await $.env.get('CLAUDE_CONFIG_DIR'),
        pluginRoot: $.plugin.root,
      })

      void recorder.start(ports, host, e.isInteractive).catch(error => $.ui.log(failed('start', error), { to: 'debug' }))

      // Each offer is made until it is answered, and again a day after the
      // answer while what it offers is still off. The time of the answer is
      // kept in the store.
      const dueAt = (answeredAt: unknown, now: number): number => {
        const due = typeof answeredAt === 'number' && Number.isFinite(answeredAt) ? answeredAt + OFFER_AGAIN_MS : 0

        return due > now ? due : 0
      }
      const closeKeepWarmOffer = async (): Promise<void> => {
        const now = await $.clock.now()
        await $.store.set('keepWarmOfferAt', now)
        offerDueAt.keepWarm = now + OFFER_AGAIN_MS
        await update($, offerAtom, () => 'closed')
      }
      const closeAutoOffer = async (): Promise<void> => {
        const now = await $.clock.now()
        await $.store.set('autoHandoffOfferAt', now)
        offerDueAt.autoHandoff = now + OFFER_AGAIN_MS
        await update($, autoOfferAtom, () => 'closed')
      }
      refreshOffers = async () => {
        const now = await $.clock.now()
        offerDueAt.keepWarm = dueAt(await $.store.get('keepWarmOfferAt'), now)
        offerDueAt.autoHandoff = dueAt(await $.store.get('autoHandoffOfferAt'), now)
        const offer = offerDueAt.keepWarm === 0 ? 'open' : 'closed'
        const autoOffer = offerDueAt.autoHandoff === 0 ? 'open' : 'closed'

        if ((await read($, offerAtom)) !== offer) {
          await update($, offerAtom, () => offer)
        }

        if ((await read($, autoOfferAtom)) !== autoOffer) {
          await update($, autoOfferAtom, () => autoOffer)
        }
      }

      setKeepWarm = async count => {
        const rows = await $.config.list().catch(() => [])
        const row = rows.find(item => item.key.startsWith('token-usage-anatomy') && item.key.endsWith('.keepWarm'))

        if (row !== undefined) {
          if (row.isLocked) {
            return 'your organization manages this setting'
          }

          const result = await $.config.set({ key: row.key, value: count })

          if (result.deny !== undefined) {
            return result.deny
          }

          // The setting holds it now: the store has nothing to add.
          await $.store.set('keepWarm', null)
        } else {
          // No row to change here (a session without the /config menu's
          // plugin rows): the store carries the choice instead.
          if (count === 0 && settingKeepWarm > 0) {
            return 'it is turned on in the plugin\'s settings; set keepWarm to 0 there (/plugin)'
          }

          await $.store.set('keepWarm', count)
        }

        config.keepWarm = count
        await closeKeepWarmOffer()
        void recorder.writeSettings()

        return undefined
      }

      // A choice the store carries applies where the setting itself is off.
      const stored = await $.store.get('keepWarm')

      if (settingKeepWarm === 0 && typeof stored === 'number' && Number.isFinite(stored)) {
        config.keepWarm = keepWarmCount(stored)
      }
      declineKeepWarm = closeKeepWarmOffer

      setAutoHandoff = async isOn => {
        const rows = await $.config.list().catch(() => [])
        const row = rows.find(item => item.key.startsWith('token-usage-anatomy') && item.key.endsWith('.autoHandoff'))

        if (row !== undefined) {
          if (row.isLocked) {
            return 'your organization manages this setting'
          }

          const result = await $.config.set({ key: row.key, value: isOn })

          if (result.deny !== undefined) {
            return result.deny
          }

          await $.store.set('autoHandoff', null)
        } else {
          if (!isOn && settingAutoHandoff) {
            return 'it is turned on in the plugin\'s settings; turn autoHandoff off there (/plugin)'
          }

          await $.store.set('autoHandoff', isOn)
        }

        config.autoHandoff = isOn
        await closeAutoOffer()
        void recorder.writeSettings()

        return undefined
      }
      declineAutoHandoff = closeAutoOffer

      if (!settingAutoHandoff && (await $.store.get('autoHandoff')) === true) {
        config.autoHandoff = true
      }

      // The viewer page's switches. The page cannot reach Claude Code, so it
      // writes what was asked to a file in the log folder; every session
      // takes a request once, by its time, and the store remembers the
      // newest one taken so a later session does not take it again.
      const takenAt = await $.store.get('settingsRequestAt')
      let storedRequestAt = typeof takenAt === 'number' && Number.isFinite(takenAt) ? takenAt : 0
      requestSeen.keepWarm = storedRequestAt
      requestSeen.autoHandoff = storedRequestAt
      applyRequest = async () => {
        const request = await recorder.readRequest()

        if (request.keepWarm !== undefined && request.keepWarm.at > requestSeen.keepWarm) {
          requestSeen.keepWarm = request.keepWarm.at
          const count = keepWarmCount(request.keepWarm.value)

          if (count !== config.keepWarm) {
            const refusal = await setKeepWarm?.(count)
            $.ui.toast(
              refusal === undefined
                ? `Keep-warm turned ${count > 0 ? 'on' : 'off'} from the viewer page.`
                : `Keep-warm was not changed from the viewer page: ${refusal}.`,
              { timeoutMs: 12_000 },
            )
          }
        }

        if (request.autoHandoff !== undefined && request.autoHandoff.at > requestSeen.autoHandoff) {
          requestSeen.autoHandoff = request.autoHandoff.at
          const isOn = request.autoHandoff.value

          if (isOn !== config.autoHandoff) {
            const refusal = await setAutoHandoff?.(isOn)
            $.ui.toast(
              refusal === undefined
                ? `Automatic handoff turned ${isOn ? 'on' : 'off'} from the viewer page.`
                : `The automatic handoff was not changed from the viewer page: ${refusal}.`,
              { timeoutMs: 12_000 },
            )
          }
        }

        const newest = Math.max(requestSeen.keepWarm, requestSeen.autoHandoff)

        if (newest > storedRequestAt) {
          storedRequestAt = newest
          await $.store.set('settingsRequestAt', newest)
        }
      }
      await applyRequest().catch(error => $.ui.log(failed('read the viewer page\'s request', error), { to: 'debug' }))
      void recorder.writeSettings()

      startHandoff = async announce => {
        const result = await recorder.handoff()
        const copied = result.isWritten ? await $.ui.copy({ text: result.text }).catch(() => undefined) : undefined
        const text = handoffText(result, copied?.isCopied === true)

        if (announce) {
          $.ui.toast(text, { timeoutMs: 20_000 })
        }

        return text
      }

      await refreshOffers()

      await $.command.register({
        name: 'token-anatomy',
        description: 'Show or hide the token chart, print the viewer link, write a handoff prompt for a new chat, or turn keep-warm or the automatic handoff on or off',
        argumentHint: '[show|hide|open|handoff|autohandoff [on|off]|keepwarm [on|off|0-12]]',
        immediate: true,
      })

      // Light or dark, for the band's palette: the theme setting, and for
      // `auto` what the terminal or the system says. Anything unclear is dark.
      refreshTheme = async () => {
        const theme = String((await $.config.list()).find(row => row.key === 'theme')?.value ?? 'dark')
        isThemeLive = theme === 'auto' || theme.startsWith('custom:')
        const light = await (async (): Promise<boolean> => {
          if (theme !== 'auto') {
            const slug = customSlug(theme)

            if (slug === undefined) {
              return isBuiltInLight(theme)
            }

            return isCustomLight(await $.fs.read(`${host.claudeDir}/themes/${slug}.json`).catch(() => ''))
          }

          const fromTerminal = lightFromColorFgBg(await $.env.get('COLORFGBG'))

          if (fromTerminal !== undefined) {
            return fromTerminal
          }

          if (host.isWindows) {
            const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
            const run = await $.process.run(['reg', 'query', key, '/v', 'AppsUseLightTheme'], { timeoutMs: 5_000 }).catch(() => undefined)

            return (run === undefined ? undefined : lightFromWindows(run.stdout)) ?? false
          }

          const mac = await $.process.run(['defaults', 'read', '-g', 'AppleInterfaceStyle'], { timeoutMs: 5_000 }).catch(() => undefined)
          const fromMac = mac === undefined ? undefined : lightFromMacStyle(mac)

          if (fromMac !== undefined) {
            return fromMac
          }

          const gnome = await $.process
            .run(['gsettings', 'get', 'org.gnome.desktop.interface', 'color-scheme'], { timeoutMs: 5_000 })
            .catch(() => undefined)

          return (gnome === undefined || gnome.exitCode !== 0 ? undefined : lightFromGnome(gnome.stdout)) ?? false
        })()
        await update($, isLightAtom, () => light)
      }
      void refreshTheme().catch(error => $.ui.log(failed('read the theme', error), { to: 'debug' }))

      // The cache countdown: once a second while the cache is warm (and one
      // more second to show it going cold), move the band's clock on, and
      // renew the cache when it is about to lapse (the keepWarm setting).
      $.clock.every(1_000, () => {
        void (async () => {
          const cache = await read($, cacheAtom)
          const now = await $.clock.now()

          if (cache.expiresAt !== null && now <= cache.expiresAt + 1_000) {
            await update($, cacheAtom, value => ({ ...value, now }))
            await recorder.keepWarm(now, cache)
          }

          // What the viewer page's switches asked for since the last look.
          if (now - requestSeen.checkedAt >= REQUEST_EVERY_MS) {
            requestSeen.checkedAt = now
            await applyRequest?.().catch(error => $.ui.log(failed('read the viewer page\'s request', error), { to: 'debug' }))
          }

          // A day after its answer, an offer is made again.
          if (offerDueAt.keepWarm !== 0 && now >= offerDueAt.keepWarm) {
            offerDueAt.keepWarm = 0
            await update($, offerAtom, () => 'open')
          }

          if (offerDueAt.autoHandoff !== 0 && now >= offerDueAt.autoHandoff) {
            offerDueAt.autoHandoff = 0
            await update($, autoOfferAtom, () => 'open')
          }
        })().catch(error => $.ui.log(failed('keep the cache warm', error), { to: 'debug' }))
      })
    } catch (error) {
      $.ui.log(failed('start', error), { to: 'debug' })
    }

    return started
  }).catch(($, e, next) => next(e))

  on('config.set', { key: 'theme' }, async ($, e, next) => {
    const result = await next(e)
    void refreshTheme?.().catch(error => $.ui.log(failed('read the theme', error), { to: 'debug' }))

    return result
  }).catch(($, e, next) => next(e))

  // Claude Code names the transcript file only in its settings-hook events.
  on('classic.SessionStart', async ($, e, next) => {
    try {
      await recorder.setTranscript(e.transcript_path)
    } catch (error) {
      $.ui.log(failed('note the transcript', error), { to: 'debug' })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.Stop', async ($, e, next) => {
    try {
      await recorder.setTranscript(e.transcript_path)
      recorder.stopped()
    } catch (error) {
      $.ui.log(failed('note the title', error), { to: 'debug' })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.SubagentStop', async ($, e, next) => {
    try {
      recorder.setAgentTranscript(e.agent_id, e.agent_transcript_path)
    } catch (error) {
      $.ui.log(failed('note a subagent transcript', error), { to: 'debug' })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      try {
        await recorder.cleared()
      } catch (error) {
        $.ui.log(failed('clear', error), { to: 'debug' })
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    // Before `next`: the transcript's size now is where this turn's responses start.
    try {
      await recorder.turnStart(e.turnId, e.text, e.agentId)
    } catch (error) {
      $.ui.log(failed('start a turn', error), { to: 'debug' })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // One model request: count what streams (characters only, never the text
  // itself), then record its usage. Every chunk passes through untouched.
  on('turn.step', async function* ($, e, next) {
    const startedAt = await $.clock.now()
    const chars: CharCounts = { thinking: 0, text: 0, toolInput: 0 }
    const stream = next(e)
    let item = await stream.next()

    while (item.done !== true) {
      const chunk = item.value

      if (chunk.kind === 'thinking' || chunk.kind === 'text') {
        chars[chunk.kind] += chunk.text.length
      } else if (chunk.kind === 'input') {
        chars.toolInput += chunk.json.length
      }

      yield chunk
      item = await stream.next()
    }

    // The stream's return value is the response; `result` holds it too.
    const result = item.value ?? (await stream.result)

    try {
      await recorder.step(e, result, chars, startedAt, await $.clock.now())
    } catch (error) {
      $.ui.log(failed('record a request', error), { to: 'debug' })
    }

    return result
  })

  on('tool.call', async ($, e, next) => {
    const result = await next(e)

    try {
      const isDenied = 'deny' in result && result.deny !== undefined
      recorder.tool(e.agentId, String(e.tool), isDenied ? 0 : resultSize(result), isDenied || result.isError === true, targetOf(e))
    } catch (error) {
      $.ui.log(failed('count a tool call', error), { to: 'debug' })
    }

    return result
  }).catch(($, e, next) => next(e))

  on('session.compact', async ($, e, next) => {
    const result = await next(e)

    try {
      if (result.skip === undefined) {
        await recorder.compacted(e, result.tokensBefore, result.tokensAfter, result.usage)
      }
    } catch (error) {
      $.ui.log(failed('note a compaction', error), { to: 'debug' })
    }

    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)

    try {
      if (e.agentId !== undefined) {
        recorder.agentEnded(e.agentId)
      } else {
        await recorder.turnComplete(e)
        // An answer given in another session since counts here too.
        void refreshOffers?.().catch(error => $.ui.log(failed('read the offers', error), { to: 'debug' }))

        if (isThemeLive) {
          void refreshTheme?.().catch(error => $.ui.log(failed('read the theme', error), { to: 'debug' }))
        }
      }
    } catch (error) {
      $.ui.log(failed('end a turn', error), { to: 'debug' })
    }

    return result
  }).catch(($, e, next) => next(e))

  // /token-anatomy [show|hide|open]. Where no surface draws the band (VS
  // Code, mobile), show and hide open and close a pane instead.
  on('command.run', { command: 'token-anatomy' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()

    if (arg === 'open') {
      const logDir = recorder.logDir

      if (logDir === undefined) {
        return { text: 'The log folder is not ready yet; try again in a moment.' }
      }

      return {
        text:
          `Viewer: ${viewerHref(logDir, await $.session.id())}\n` +
          `Open it in a browser. It reads the logs in ${logDir} and needs no network.`,
      }
    }

    if (arg === 'handoff') {
      if (startHandoff === undefined) {
        return { text: 'The session is still starting; try again in a moment.' }
      }

      // A saved one takes no request: answer with it now.
      if (isFresh(await read($, handoffAtom), await read($, promptNoAtom))) {
        return { text: await startHandoff(false) }
      }

      // Writing one is a model request over the whole conversation: do not hold the command for it.
      void startHandoff(true).catch(error => $.ui.log(failed('write a handoff', error), { to: 'debug' }))

      return {
        text:
          'Writing a handoff prompt from this conversation, with one model request. A notice says when it is on the clipboard' +
          (recorder.logDir === undefined ? '.' : `; it is saved at ${handoffPath(recorder.logDir, await $.session.id())}`),
      }
    }

    if (arg === 'autohandoff' || arg.startsWith('autohandoff ')) {
      const value = arg.slice('autohandoff'.length).trim()

      if (value === '') {
        return { text: autoHandoffStatus(config.autoHandoff) }
      }

      if (value !== 'on' && value !== 'off') {
        return { text: USAGE }
      }

      if (setAutoHandoff === undefined) {
        return { text: 'The session is still starting; try again in a moment.' }
      }

      const problem = await setAutoHandoff(value === 'on')

      return { text: problem === undefined ? autoHandoffStatus(value === 'on') : `Automatic handoff was not changed: ${problem}.` }
    }

    if (arg === 'keepwarm' || arg.startsWith('keepwarm ')) {
      const value = arg.slice('keepwarm'.length).trim()

      if (value === '') {
        return { text: keepWarmStatus(config.keepWarm) }
      }

      const count = value === 'on' ? KEEP_WARM_ON : value === 'off' ? 0 : /^\d+$/.test(value) ? keepWarmCount(Number(value)) : undefined

      if (count === undefined) {
        return { text: USAGE }
      }

      if (setKeepWarm === undefined) {
        return { text: 'The session is still starting; try again in a moment.' }
      }

      const problem = await setKeepWarm(count)

      return { text: problem === undefined ? keepWarmStatus(count) : `Keep-warm was not changed: ${problem}.` }
    }

    if (arg !== '' && arg !== 'show' && arg !== 'hide') {
      return { text: USAGE }
    }

    const surfaces = await $.session.surfaces()
    const hasBand = surfaces.length === 0 || surfaces.some(surface => surface === 'terminal' || surface === 'desktop')

    if (!hasBand) {
      const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE_ID)

      if (arg === 'hide' || (arg === '' && isOpen)) {
        await $.ui.close({ id: PANE_ID })

        return { text: 'Token chart closed. /token-anatomy show opens it again.' }
      }

      const opened = await $.ui.open({ id: PANE_ID, title: 'Token anatomy' })

      return {
        text: opened.isPlaced ? 'Token chart opened in a pane.' : `The token chart could not open a pane here (${opened.reason}).`,
      }
    }

    const hide = arg === 'hide' || (arg === '' && !(await read($, isHiddenAtom)))
    await update($, isHiddenAtom, () => hide)

    if (hide) {
      return { text: 'Token chart hidden. /token-anatomy show brings it back.' }
    }

    return {
      text:
        (await read($, rowsAtom)).length > 0
          ? 'Token chart shown above the prompt.'
          : 'Token chart on: it appears above the prompt after your first prompt.',
    }
  }).catch(() => ({ text: 'token-anatomy: that did not work; the debug log says why.' }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const cache = await read($, cacheAtom)
    const now = Math.max(cache.now, await $.clock.now())
    const logDir = recorder.logDir
    const isKeepWarmOffered = config.keepWarm === 0 && cache.isTtlKnown === true && (await read($, offerAtom)) === 'open'
    const facts = {
      rows: await read($, rowsAtom),
      preloaded: await read($, preloadedAtom),
      cache,
      handoff: await read($, handoffAtom),
      promptNo: await read($, promptNoAtom),
      now,
      profile: recorder.profile,
      keepWarm: config.keepWarm,
    }
    const view: BandView = {
      rows: await read($, rowsAtom),
      promptCount: await read($, promptNoAtom),
      unit: await read($, unitAtom),
      isLight: await read($, isLightAtom),
      cache: cacheLeft(cache, now, config.keepWarm),
      offer: isKeepWarmOffered ? { count: KEEP_WARM_ON } : undefined,
      advice: suggested(adviceFor(facts)),
      // One offer at a time: this one once keep-warm's is answered, and only where a handoff would pay.
      autoOffer: !config.autoHandoff && !isKeepWarmOffered && (await read($, autoOfferAtom)) === 'open' && isHandoffWorthIt(facts),
      preloaded: await read($, preloadedAtom),
      sessionUsd: await read($, sessionUsdAtom),
      columns: e.props.bodyColumns,
      maxRows: e.props.maxRows,
      pricesAsOf: PRICES.asOf,
      viewer:
        logDir === undefined
          ? undefined
          : { href: viewerHref(logDir, await $.session.id()), path: `${logDir}/viewer.html` },
    }
    const actions: BandActions = {
      hide: () => void update($, isHiddenAtom, () => true),
      show: () => void update($, isHiddenAtom, () => false),
      setUnit: unit => void update($, unitAtom, () => unit),
      enableKeepWarm: () => {
        void setKeepWarm?.(KEEP_WARM_ON)
          .then(problem => (problem === undefined ? undefined : $.ui.toast(`Keep-warm was not turned on: ${problem}.`)))
          .catch(error => $.ui.log(failed('turn keep-warm on', error), { to: 'debug' }))
      },
      declineKeepWarm: () => void declineKeepWarm?.().catch(error => $.ui.log(failed('close the keep-warm offer', error), { to: 'debug' })),
      handoff: () => void startHandoff?.(true).catch(error => $.ui.log(failed('write a handoff', error), { to: 'debug' })),
      enableAutoHandoff: () => {
        void setAutoHandoff?.(true)
          .then(problem => (problem === undefined ? undefined : $.ui.toast(`Automatic handoff was not turned on: ${problem}.`)))
          .catch(error => $.ui.log(failed('turn the automatic handoff on', error), { to: 'debug' }))
      },
      declineAutoHandoff: () => void declineAutoHandoff?.().catch(error => $.ui.log(failed('close the handoff offer', error), { to: 'debug' })),
    }

    return drawBand($.ui.resolve(e), view, actions, await read($, isHiddenAtom)) ?? next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    const cache = await read($, cacheAtom)
    const now = Math.max(cache.now, await $.clock.now())
    const logDir = recorder.logDir
    const isKeepWarmOffered = config.keepWarm === 0 && cache.isTtlKnown === true && (await read($, offerAtom)) === 'open'
    const facts = {
      rows: await read($, rowsAtom),
      preloaded: await read($, preloadedAtom),
      cache,
      handoff: await read($, handoffAtom),
      promptNo: await read($, promptNoAtom),
      now,
      profile: recorder.profile,
      keepWarm: config.keepWarm,
    }
    const view: BandView = {
      rows: await read($, rowsAtom),
      promptCount: await read($, promptNoAtom),
      unit: await read($, unitAtom),
      isLight: await read($, isLightAtom),
      cache: cacheLeft(cache, now, config.keepWarm),
      offer: isKeepWarmOffered ? { count: KEEP_WARM_ON } : undefined,
      advice: suggested(adviceFor(facts)),
      // One offer at a time: this one once keep-warm's is answered, and only where a handoff would pay.
      autoOffer: !config.autoHandoff && !isKeepWarmOffered && (await read($, autoOfferAtom)) === 'open' && isHandoffWorthIt(facts),
      preloaded: await read($, preloadedAtom),
      sessionUsd: await read($, sessionUsdAtom),
      columns: e.props.bodyColumns,
      maxRows: Math.max(e.props.scroll.bodyRows, 16),
      pricesAsOf: PRICES.asOf,
      viewer:
        logDir === undefined
          ? undefined
          : { href: viewerHref(logDir, await $.session.id()), path: `${logDir}/viewer.html` },
    }
    const actions: BandActions = {
      hide: () => void $.ui.close({ id: PANE_ID }),
      show: () => undefined,
      setUnit: unit => void update($, unitAtom, () => unit),
      enableKeepWarm: () => {
        void setKeepWarm?.(KEEP_WARM_ON)
          .then(problem => (problem === undefined ? undefined : $.ui.toast(`Keep-warm was not turned on: ${problem}.`)))
          .catch(error => $.ui.log(failed('turn keep-warm on', error), { to: 'debug' }))
      },
      declineKeepWarm: () => void declineKeepWarm?.().catch(error => $.ui.log(failed('close the keep-warm offer', error), { to: 'debug' })),
      handoff: () => void startHandoff?.(true).catch(error => $.ui.log(failed('write a handoff', error), { to: 'debug' })),
      enableAutoHandoff: () => {
        void setAutoHandoff?.(true)
          .then(problem => (problem === undefined ? undefined : $.ui.toast(`Automatic handoff was not turned on: ${problem}.`)))
          .catch(error => $.ui.log(failed('turn the automatic handoff on', error), { to: 'debug' }))
      },
      declineAutoHandoff: () => void declineAutoHandoff?.().catch(error => $.ui.log(failed('close the handoff offer', error), { to: 'debug' })),
    }
    const { Text } = $.ui.resolve(e)

    return (
      drawBand($.ui.resolve(e), view, actions, false) ?? (
        <Text dimColor>The token chart fills in after your first prompt.</Text>
      )
    )
  }).catch(($, e, next) => next(e))
}
