import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { barCells, barCount, cacheText, contextLine, preloadedLine, rebuiltLine, requestLabel, segmentValues, viewerHref } from '../hooks/band'
import { countdown, money, percent, tokensShort } from '../hooks/format'
import {
  customSlug,
  isCustomLight,
  lightFromColorFgBg,
  lightFromGnome,
  lightFromMacStyle,
  lightFromWindows,
} from '../hooks/theme'
import type { CostRow } from '../types'

const row = (n: number, label: string, scale = 1): CostRow => ({
  n,
  label,
  // 7,310 tokens at scale 1: mostly cache reads, as in real sessions.
  tokens: { input: 10 * scale, cacheRead: 5_000 * scale, cacheWrite: 2_000 * scale, reasoning: 120 * scale, answer: 180 * scale },
  subagentTokens: 0,
  subagentCacheRead: 0,
  parts: { input: 0.00004, cacheRead: 0.001, cacheWrite: 0.016, reasoning: 0.0024, answer: 0.0036 },
  subagentUsd: 0,
  unattributedUsd: 0,
  overUsd: 0,
  requests: 4 * scale,
  context: { tokens: 60_000 + 10_000 * n, window: 1_000_000 },
})

const ROWS = [row(1, 'Explain the log fields'), row(2, 'Fix the parser', 3), row(3, 'Add tests', 2)]

describe('format', () => {
  test('money', () => {
    expect([123.4, 12.34, 0.1234, 0.01234, 0.0004, 0].map(money)).toEqual([
      '$123',
      '$12.3',
      '$0.12',
      '$0.012',
      '<$0.001',
      '$0',
    ])
  })

  test('tokens', () => {
    expect([999, 8_200, 150_000, 999_960, 1_000_000, 1_250_000].map(tokensShort)).toEqual([
      '999',
      '8.2k',
      '150k',
      '1M',
      '1M',
      '1.3M',
    ])
  })

  test('countdown and percent', () => {
    expect(countdown(299_001)).toBe('5:00')
    expect(countdown(59_000)).toBe('0:59')
    expect(countdown(3_600_000)).toBe('1:00:00')
    expect(percent(19_700, 1_000_000)).toBe('2.0%')
  })
})

describe('bars', () => {
  test('one bar per nine columns after the axis', () => {
    expect([80, 17, 10].map(barCount)).toEqual([8, 1, 1])
  })

  test('parts fill from the bottom on rounded running totals', () => {
    const values = { cacheRead: 50, cacheWrite: 25, input: 0, reasoning: 0, answer: 25, subagents: 0, unattributed: 0 }

    expect(barCells(values, 100, 8, 100)).toEqual([
      'cacheRead',
      'cacheRead',
      'cacheRead',
      'cacheRead',
      'cacheWrite',
      'cacheWrite',
      'answer',
      'answer',
    ])
    // A small bar still shows: at least one row, never more than its height.
    const small = { ...values, cacheRead: 1, cacheWrite: 0, answer: 0 }
    expect(barCells(small, 1, 8, 100).filter(Boolean)).toHaveLength(1)
    expect(barCells(values, 1, 8, 100)).toHaveLength(8)
    expect(barCells(values, 0, 3, 100)).toEqual([undefined, undefined, undefined])
  })

  test('the cache countdown changes colour as it runs out', () => {
    expect(cacheText({ remainingMs: 200_000, ttlMs: 300_000 })).toEqual({ text: 'cache warm 3:20', color: '#1baf7a' })
    expect(cacheText({ remainingMs: 100_000, ttlMs: 300_000 }).color).toBe('#eda100')
    expect(cacheText({ remainingMs: 40_000, ttlMs: 300_000 }).color).toBe('#eb6834')
    expect(cacheText({ remainingMs: 10_000, ttlMs: 300_000 }).color).toBe('#d63c3c')
    expect(cacheText({ remainingMs: 0, ttlMs: 300_000 })).toEqual({ text: 'cache cold' })
  })

  test('the countdown says how often the cache was renewed, when the setting is on', () => {
    const extended = { used: 1, limit: 2 }

    expect(cacheText({ remainingMs: 200_000, ttlMs: 300_000, extends: extended }).text).toBe('cache warm 3:20 · renewed 1 of 2')
    expect(cacheText({ remainingMs: 200_000, ttlMs: 300_000, extends: { used: 0, limit: 2 } }).text).toBe('cache warm 3:20 · renewed 0 of 2')
    expect(cacheText({ remainingMs: 0, ttlMs: 300_000, extends: { used: 2, limit: 2 } }).text).toBe('cache cold (renewed 2 of 2)')
    expect(cacheText({ remainingMs: 0, ttlMs: 300_000, extends: { used: 0, limit: 2 } }).text).toBe('cache cold')
  })

  test('the preloaded line counts what does not fit instead of cutting it', () => {
    const preloaded = {
      tokens: 19_700,
      window: 1_000_000,
      parts: [
        { name: 'System tools', tokens: 12_500 },
        { name: 'System prompt', tokens: 6_000 },
        { name: 'Memory files', tokens: 1_200 },
      ],
    }

    expect(preloadedLine(preloaded, 200)).toBe(
      'Preloaded context 19.7k (2.0% of 1M) used before you type: System tools 12.5k · System prompt 6k · Memory files 1.2k',
    )
    expect(preloadedLine(preloaded, 90)).toBe(
      'Preloaded context 19.7k (2.0% of 1M) used before you type: System tools 12.5k · +2 more',
    )
  })

  test('the context line names the window and why bars outgrow it', () => {
    const context = { tokens: 87_994, window: 1_000_000 }

    expect(contextLine(context, 80)).toBe('Context now 88k (8.8% of 1M) · re-sent with every request, so bars add up')
    expect(contextLine(context, 60)).toBe('Context now 88k (8.8% of 1M) · re-sent with every request')
    expect(contextLine(context, 30)).toBe('Context now 88k (8.8% of 1M)')
  })

  test('bars rebuilt from the transcript are named, and why; nothing where every bar was recorded', () => {
    const rebuilt = (n: number): CostRow => ({ ...row(n, `#${n}`), isRebuilt: true })

    expect(rebuiltLine(ROWS, 130)).toBeUndefined()
    expect(rebuiltLine([rebuilt(1), rebuilt(2), rebuilt(3), row(4, 'Add tests')], 130)).toBe(
      '#1–#3 rebuilt from the transcript: sent before the mod was recording, so not checked against Claude Code’s own cost count',
    )
    expect(rebuiltLine([rebuilt(1), rebuilt(2), row(3, 'Add tests')], 80)).toBe('#1–#2 rebuilt from the transcript: sent before the mod was recording')
    expect(rebuiltLine([rebuilt(7), row(8, 'Add tests')], 40)).toBe('#7 rebuilt from the transcript')
    // Not next to one another: counted, not listed.
    expect(rebuiltLine([rebuilt(1), row(2, 'Fix the parser'), rebuilt(3)], 40)).toBe('2 bars rebuilt from the transcript')
  })

  test('each bar counts its requests; bars from an earlier version show none', () => {
    expect([10, 1, undefined].map(requestLabel)).toEqual(['10 req', '1 req', ''])
  })

  test('the viewer link is a file URL, escaped', () => {
    expect(viewerHref('/Users/me/.claude/token-usage-anatomy', 'abc')).toBe(
      'file:///Users/me/.claude/token-usage-anatomy/viewer.html#abc',
    )
    expect(viewerHref('C:/Users/Me Two/logs #1', 'a b')).toBe('file:///C:/Users/Me%20Two/logs%20%231/viewer.html#a%20b')
  })
})

describe('theme', () => {
  test('auto: terminal, macOS, GNOME and Windows answers', () => {
    expect(lightFromColorFgBg('0;15')).toBe(true)
    expect(lightFromColorFgBg('15;0')).toBe(false)
    expect(lightFromColorFgBg(undefined)).toBeUndefined()
    expect(lightFromMacStyle({ exitCode: 0, stdout: 'Dark\n', stderr: '' })).toBe(false)
    expect(
      lightFromMacStyle({ exitCode: 1, stdout: '', stderr: 'The domain/default pair of (x, AppleInterfaceStyle) does not exist' }),
    ).toBe(true)
    expect(lightFromGnome("'prefer-dark'\n")).toBe(false)
    expect(lightFromGnome("'default'\n")).toBe(true)
    expect(lightFromWindows('    AppsUseLightTheme    REG_DWORD    0x1\r\n')).toBe(true)
    expect(lightFromWindows('    AppsUseLightTheme    REG_DWORD    0x0\r\n')).toBe(false)
  })

  test('custom themes, and slugs that cannot leave the themes folder', () => {
    expect(customSlug('custom:solar-light')).toBe('solar-light')
    expect(customSlug('custom:../../etc/passwd')).toBeUndefined()
    expect(customSlug('dark')).toBeUndefined()
    expect(isCustomLight('{"base":"light-daltonized"}')).toBe(true)
    expect(isCustomLight('not json')).toBe(false)
  })
})

// The band through Claude Code's own drawing. Session values are seeded
// beneath the plugin; the first write to a key hands it to the kit's own
// store, which redraws the band as the engine would.
function seed(on: On, values: Record<string, unknown>): void {
  const plugin = 'token-usage-anatomy'
  const seeded = new Map(Object.entries(values))
  mock.clock(on, { now: 1_000_000 })

  // The read goes through to the kit first, so the band is subscribed to it.
  on('state.get', async ($, e, next) => {
    const read = await next(e)

    return e.plugin === plugin && seeded.has(e.key) ? { value: { value: seeded.get(e.key), version: 1 } } : read
  })
  on('state.set', ($, e, next) => {
    if (e.plugin === plugin) {
      seeded.delete(e.key)
    }

    return next(e)
  })
}

const BAND = (maxRows = 24) =>
  ({
    plugin: 'token-usage-anatomy',
    component: 'AbovePrompt',
    requestId: 'band',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: maxRows },
      view: {},
    },
  }) as const

const BASE = {
  rows: { shape: 'rows-1', value: ROWS },
  promptNo: 3,
  cache: { shape: 'cache-1', value: { expiresAt: 1_240_000, ttlMs: 300_000, now: 1_000_000 } },
}

describe('the band', () => {
  for (const surface of ['terminal', 'desktop'] as const) {
    test(`tokens first, a button for dollars (${surface})`, async ($, on) => {
      seed(on, BASE)
      const ui = await $.ui.mount({ ...BAND(), surface })

      // New tokens first: cache reads, the context re-sent with each request, have their own view.
      expect((await ui.find({ type: 'Text', text: /New tokens per prompt/ }))?.text).toBe('New tokens per prompt ')
      expect(await ui.find({ type: 'Text', text: /last 3 of 3: 13.9k new, plus 30k cache reads/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /cache warm 4:00/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /Explai… +Fix th… +Add te…/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: / cache write / })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: / cache read / })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /4 req +12 req +8 req/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^Context now 90k \(9\.0% of 1M\) · re-sent with every request/ })).toBeDefined()

      await ui.press({ key: 'unit-cacheRead' })
      expect(await ui.find({ type: 'Text', text: /Cache reads per prompt/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /last 3 of 3: 30k re-read from the cache/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: / cache read / })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: / cache write / })).toBeUndefined()

      await ui.press({ key: 'unit-usd' })
      expect(await ui.find({ type: 'Text', text: /API list-price equivalent per prompt/ })).toBeDefined()

      await ui.press({ key: 'unit-tokens' })
      expect(await ui.find({ type: 'Text', text: /New tokens per prompt/ })).toBeDefined()
      await ui.unmount()
    })
  }

  test('hidden, it is one line with a Show button', async ($, on) => {
    seed(on, { ...BASE, isHidden: true })
    const ui = await $.ui.mount({ ...BAND(), surface: 'terminal' })

    expect(await ui.find({ type: 'Text', text: /Token chart hidden/ })).toBeDefined()
    await ui.press({ key: 'show' })
    expect(await ui.find({ type: 'Text', text: /New tokens per prompt/ })).toBeDefined()
    await ui.unmount()
  })

  const MISSED = { ...BASE, rows: { shape: 'rows-1', value: [ROWS[0], { ...ROWS[1], cacheLost: 452_233 }, ROWS[2]] } }

  test('a cache miss is marked under its bar', async ($, on) => {
    seed(on, MISSED)
    const ui = await $.ui.mount({ ...BAND(), surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /missed/ }))?.text).toBe('missed  ')
    expect((await ui.find({ type: 'Text', text: /✗/ }))?.text).toBe('✗ 452k   ')
    await ui.unmount()
  })

  test('short on rows, the line names the prompts that missed', async ($, on) => {
    seed(on, MISSED)
    const ui = await $.ui.mount({ ...BAND(5), surface: 'terminal' })

    expect(await ui.find({ type: 'Text', text: /cache missed at #2/ })).toBeDefined()
    await ui.unmount()
  })

  test('a cache kept warm past its lifetime is marked under the prompt that read it', async ($, on) => {
    seed(on, { ...BASE, rows: { shape: 'rows-1', value: [ROWS[0], ROWS[1], { ...ROWS[2], cacheKept: 88_000 }] } })
    const ui = await $.ui.mount({ ...BAND(), surface: 'terminal' })

    expect((await ui.find({ type: 'Text', text: /kept/ }))?.text).toBe('  kept  ')
    expect((await ui.find({ type: 'Text', text: /✓/ }))?.text).toBe('✓ 88k    ')
    await ui.unmount()
  })

  test('no misses, no missed row', async ($, on) => {
    seed(on, BASE)
    const ui = await $.ui.mount({ ...BAND(), surface: 'terminal' })

    expect(await ui.find({ type: 'Text', text: /missed/ })).toBeUndefined()
    await ui.unmount()
  })

  test('short on rows, it is one line', async ($, on) => {
    seed(on, BASE)
    const ui = await $.ui.mount({ ...BAND(5), surface: 'terminal' })

    expect(await ui.find({ type: 'Text', text: /last prompt 4.6k · 3 prompts 13.9k · context 90k \(9\.0%\)/ })).toBeDefined()
    await ui.unmount()
  })

  test('in VS Code the same chart is drawn in a pane', async ($, on) => {
    seed(on, BASE)
    const ui = await $.ui.mount({
      plugin: 'token-usage-anatomy',
      surface: 'vscode',
      component: 'Pane',
      requestId: 'token-anatomy',
      props: {
        title: 'Token anatomy',
        isFocused: false,
        bodyColumns: 60,
        placement: 'dock',
        scroll: { offset: 0, bodyRows: 20 },
        view: {},
      },
    })

    expect(await ui.find({ type: 'Text', text: /New tokens per prompt/ })).toBeDefined()
    await ui.unmount()
  })

  test('subagents count their own cache reads in the cache read view, the rest as new', () => {
    const withAgents = { ...row(1, 'Delegate'), subagentTokens: 10_000, subagentCacheRead: 7_000 }

    expect(segmentValues(withAgents, 'tokens')).toMatchObject({ cacheRead: 0, subagents: 3_000 })
    expect(segmentValues(withAgents, 'cacheRead')).toEqual({ cacheRead: 5_000, cacheWrite: 0, input: 0, reasoning: 0, answer: 0, subagents: 7_000, unattributed: 0 })
    // A bar an earlier version kept has no split: all of it counts as new.
    expect(segmentValues({ ...withAgents, subagentCacheRead: undefined }, 'tokens').subagents).toBe(10_000)
  })
})

describe('/token-anatomy', () => {
  const run = (args: string) => ({
    command: 'token-anatomy',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  }) as const

  test('hide, show, and a usage line for anything else', async ($, on) => {
    seed(on, {})
    on('session.surfaces', () => ({ value: ['terminal'] }))

    expect((await $.command.run(run('hide'))).text).toBe('Token chart hidden. /token-anatomy show brings it back.')
    expect((await $.command.run(run('show'))).text).toBe(
      'Token chart on: it appears above the prompt after your first prompt.',
    )
    expect((await $.command.run(run('sideways'))).text).toBe('Usage: /token-anatomy [show|hide|open|handoff|autohandoff [on|off]|keepwarm [on|off|0-12]]')
  })

  test('where no surface draws the band, show opens a pane', async ($, on) => {
    seed(on, {})
    on('session.surfaces', () => ({ value: ['vscode'] }))
    on('ui.panes', () => ({ value: [] }))
    on('ui.open', () => ({ value: { isPlaced: true } }))

    expect((await $.command.run(run('show'))).text).toBe('Token chart opened in a pane.')
  })
})


