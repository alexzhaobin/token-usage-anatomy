// The chart above the prompt (and in a pane where a surface has no band):
// one stacked bar per prompt in one of three views. New tokens (the
// default) leave out cache reads, the context re-sent with every request,
// which have a view of their own; the third is the API list-price
// equivalent in dollars. Pure drawing over the session's values:
// register.tsx reads the values and hands over the surface's elements.

import type { BoxProps, ButtonProps, ElementConstructor, LinkProps, RenderElement, TextProps } from 'claude-code'

import { adviceLine } from './advice'
import type { Advice } from './advice'
import { countdown, money, percent, tokensShort } from './format'
import type { CostRow, Preloaded } from '../types'

export type Elements = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
  Link: ElementConstructor<LinkProps>
}

/** `tokens` is new tokens: everything but cache reads. */
export type Unit = 'tokens' | 'cacheRead' | 'usd'

export const UNITS: ReadonlyArray<{ unit: Unit; button: string; title: string }> = [
  { unit: 'tokens', button: 'new tokens', title: 'New tokens per prompt' },
  { unit: 'cacheRead', button: 'cache read', title: 'Cache reads per prompt' },
  { unit: 'usd', button: '$', title: 'API list-price equivalent per prompt' },
]

/** The left axis, each bar's column and the bar itself, in cells. */
export const AXIS = 8
export const COLUMN = 9
const BAR = 6
const MAX_BAR_ROWS = 8
const MIN_BAR_ROWS = 3

/** Below half a tenth of a cent a dollar difference is noise. */
const NOISE_USD = 0.0005

/** A cache miss's mark, the countdown's last colour. */
const MISS_COLOR = '#d63c3c'

/** A cache kept warm past its lifetime: the countdown's first colour. */
const KEPT_COLOR = '#1baf7a'

export type SegmentKey = 'cacheRead' | 'cacheWrite' | 'input' | 'reasoning' | 'answer' | 'subagents' | 'unattributed'

type Segment = { key: SegmentKey; label: string; light: string; dark: string }

/**
 * Bottom to top. Each part keeps its colour wherever it appears (band and
 * viewer alike), whatever its rank.
 */
export const SEGMENTS: readonly Segment[] = [
  { key: 'cacheRead', label: 'cache read', light: '#2a78d6', dark: '#3987e5' },
  { key: 'cacheWrite', label: 'cache write', light: '#eb6834', dark: '#d95926' },
  { key: 'input', label: 'input', light: '#1baf7a', dark: '#199e70' },
  { key: 'reasoning', label: 'thinking', light: '#eda100', dark: '#c98500' },
  { key: 'answer', label: 'answer', light: '#e87ba4', dark: '#d55181' },
  { key: 'subagents', label: 'subagents', light: '#008300', dark: '#008300' },
  { key: 'unattributed', label: 'unattributed', light: '#8a8984', dark: '#6b6a64' },
]

const colorOf = (key: SegmentKey, isLight: boolean): string => {
  const segment = SEGMENTS.find(item => item.key === key)

  return segment === undefined ? '' : isLight ? segment.light : segment.dark
}

export function segmentValues(row: CostRow, unit: Unit): Record<SegmentKey, number> {
  const agentRead = row.subagentCacheRead ?? 0

  if (unit === 'tokens') {
    return { ...row.tokens, cacheRead: 0, subagents: Math.max(0, row.subagentTokens - agentRead), unattributed: 0 }
  }

  if (unit === 'cacheRead') {
    return { cacheRead: row.tokens.cacheRead, cacheWrite: 0, input: 0, reasoning: 0, answer: 0, subagents: agentRead, unattributed: 0 }
  }

  return { ...row.parts, subagents: row.subagentUsd, unattributed: row.unattributedUsd }
}

export function barTotal(row: CostRow, unit: Unit): number {
  return Object.values(segmentValues(row, unit)).reduce((sum, value) => sum + value, 0)
}

export const amount = (value: number, unit: Unit): string => (unit === 'usd' ? money(value) : tokensShort(value))

/** How many prompts' bars fit across. */
export function barCount(columns: number): number {
  return Math.max(1, Math.floor((columns - AXIS) / COLUMN))
}

/**
 * Which part fills each row of a bar, bottom first: the bar's height is its
 * share of the tallest, at least one row if it is anything at all, and the
 * parts' edges fall on rounded running totals.
 */
export function barCells(
  values: Record<SegmentKey, number>,
  total: number,
  height: number,
  tallest: number,
): Array<SegmentKey | undefined> {
  const cells: Array<SegmentKey | undefined> = new Array<SegmentKey | undefined>(height).fill(undefined)

  if (total <= 0 || tallest <= 0) {
    return cells
  }

  const filled = Math.min(height, Math.max(1, Math.round((total / tallest) * height)))
  let running = 0
  let edge = 0

  for (const segment of SEGMENTS) {
    running += values[segment.key]
    const next = Math.min(filled, Math.round((running / total) * filled))

    for (let row = edge; row < next; row += 1) {
      cells[row] = segment.key
    }

    edge = Math.max(edge, next)
  }

  return cells
}

export type CacheLeft = {
  remainingMs: number
  ttlMs: number
  /** Keep-warm requests since the last prompt, of the limit; absent when the setting is off. */
  extends?: { used: number; limit: number }
}

/**
 * The cache countdown: green, yellow, orange, red as its lifetime runs
 * out, then how many times the mod has renewed it since the last prompt.
 */
export function cacheText(cache: CacheLeft): { text: string; color?: string } {
  const kept = cache.extends

  if (cache.remainingMs <= 0) {
    return { text: kept !== undefined && kept.used > 0 ? `cache cold (renewed ${kept.used} of ${kept.limit})` : 'cache cold' }
  }

  const share = cache.ttlMs > 0 ? cache.remainingMs / cache.ttlMs : 0
  const color = share > 0.5 ? '#1baf7a' : share > 0.25 ? '#eda100' : share > 0.1 ? '#eb6834' : '#d63c3c'

  return { text: `cache warm ${countdown(cache.remainingMs)}` + (kept === undefined ? '' : ` · renewed ${kept.used} of ${kept.limit}`), color }
}

/**
 * `Preloaded context 19.7k (2.0% of 1M) used before you type: System tools
 * 12.5k · System prompt 6k · +2 more`: largest parts first, as many as fit,
 * the rest counted rather than cut.
 */
export function preloadedLine(preloaded: Preloaded, columns: number): string {
  const head =
    `Preloaded context ${tokensShort(preloaded.tokens)} ` +
    `(${percent(preloaded.tokens, preloaded.window)} of ${tokensShort(preloaded.window)}) used before you type`
  const parts = preloaded.parts.map(part => `${part.name} ${tokensShort(part.tokens)}`)
  let shown = 0

  for (let count = parts.length; count >= 0; count -= 1) {
    const rest = parts.length - count
    const line = head + (count > 0 ? `: ${parts.slice(0, count).join(' · ')}` : '') + (rest > 0 ? ` · +${rest} more` : '')

    if (line.length <= columns || count === 0) {
      shown = count
      break
    }
  }

  const rest = parts.length - shown

  return head + (shown > 0 ? `: ${parts.slice(0, shown).join(' · ')}` : '') + (rest > 0 ? ` · +${rest} more` : '')
}

/** The context window after the latest prompt that knows it. */
function latestContext(rows: readonly CostRow[]): CostRow['context'] {
  return [...rows].reverse().find(row => row.context !== undefined)?.context
}

/**
 * `Context now 88k (8.8% of 1M) · re-sent with every request, so bars add up`,
 * the reason shortened, then dropped, where it does not fit. It sits under
 * the bars so the two numbers are never read as one.
 */
export function contextLine(context: NonNullable<CostRow['context']>, columns: number): string {
  const head = `Context now ${tokensShort(context.tokens)} (${percent(context.tokens, context.window)} of ${tokensShort(context.window)})`
  const reason = [' · re-sent with every request, so bars add up', ' · re-sent with every request', '']

  return head + (reason.find(text => head.length + text.length <= columns) ?? '')
}

/**
 * `#1–#5 rebuilt from the transcript: sent before the mod was recording`,
 * for the bars drawn from Claude Code's own record; shortened where it does
 * not fit, and nothing when every bar was recorded.
 */
export function rebuiltLine(rows: readonly CostRow[], columns: number): string | undefined {
  const rebuilt = rows.filter(row => row.isRebuilt === true)
  const first = rebuilt[0]
  const last = rebuilt.at(-1)

  if (first === undefined || last === undefined) {
    return undefined
  }

  const isRun = last.n - first.n + 1 === rebuilt.length
  const which = rebuilt.length === 1 ? `#${first.n}` : isRun ? `#${first.n}–#${last.n}` : `${rebuilt.length} bars`
  const head = `${which} rebuilt from the transcript`
  const reason = [': sent before the mod was recording, so not checked against Claude Code’s own cost count', ': sent before the mod was recording', '']

  return head + (reason.find(text => head.length + text.length <= columns) ?? '')
}

/** Under each bar: how many model requests made it. */
export const requestLabel = (requests: number | undefined): string =>
  requests === undefined ? '' : `${requests} req`

const rowsFor = (length: number, columns: number): number => Math.max(1, Math.ceil(length / Math.max(1, columns)))

const cut = (label: string, width: number): string =>
  label.length > width ? `${label.slice(0, width - 1)}…` : label

export type BandView = {
  rows: readonly CostRow[]
  /** The prompts so far (bars kept: the last 60). */
  promptCount: number
  unit: Unit
  isLight: boolean
  cache?: CacheLeft
  preloaded: Preloaded | null
  /** Claude Code's own count of the session's cost. */
  sessionUsd: number | null
  /** The cells the tree is laid out in. */
  columns: number
  /** The rows it may take before it scrolls. */
  maxRows: number
  pricesAsOf: string
  /** The viewer page: a link on surfaces that draw links, else its path. */
  viewer?: { href: string; path: string }
  /** Keep-warm is off and the person has not said no: offer it, with this many renewals. */
  offer?: { count: number }
  /** A new chat would clearly cost less than carrying on: say so, with a button for the handoff. */
  advice?: Advice
  /** The automatic handoff is off, would pay here, and the person has not said no: offer it. */
  autoOffer?: boolean
}

export type BandActions = {
  hide: () => void
  show: () => void
  setUnit: (unit: Unit) => void
  enableKeepWarm: () => void
  declineKeepWarm: () => void
  /** Writes the handoff prompt, or copies the saved one. */
  handoff: () => void
  enableAutoHandoff: () => void
  declineAutoHandoff: () => void
}

/** The cells the handoff button takes beside the hint: a space, then `1: Write handoff`. */
const ADVICE_BUTTON = 17

/** The offer to write a handoff before the cache lapses, shortened where it would take more than two rows. */
export function autoOfferLine(columns: number): string {
  const full =
    'Write a handoff prompt for a new chat just before the cache lapses? One request each time, and only when a new chat would start much smaller, so a long break leaves you a cheap way back.'
  const short = 'Write a handoff prompt for a new chat just before the cache lapses? One request each time.'

  return full.length + OFFER_BUTTONS <= columns * 2 ? full : short
}

/** The cells the offer's two buttons take beside its sentence: a space, `1: Turn on`, two spaces, `2: No thanks`. */
const OFFER_BUTTONS = 25

/** The offer to keep the cache warm, shortened where the full sentence would take more than two rows. */
export function offerLine(count: number, columns: number): string {
  const full = `Keep the cache warm while you are away? Up to ${count} small requests after your last prompt, each a cache read, so coming back does not write the context again.`
  const short = `Keep the cache warm while you are away? Up to ${count} small requests after your last prompt.`

  return full.length + OFFER_BUTTONS <= columns * 2 ? full : short
}

/** The other two views' buttons, keyed by view. */
const otherUnits = (unit: Unit) => UNITS.filter(item => item.unit !== unit)

type Span = { text: string; bold?: boolean; dim?: boolean; color?: string }

function titleSpans(view: BandView, shown: readonly CostRow[]): Span[] {
  const sum = (pick: (row: CostRow) => number): number => shown.reduce((total, row) => total + pick(row), 0)
  const of = `last ${shown.length} of ${Math.max(view.promptCount, shown.at(-1)?.n ?? 0)}`

  if (view.unit === 'tokens') {
    const usd = sum(row => barTotal(row, 'usd'))
    const read = sum(row => barTotal(row, 'cacheRead'))

    return [
      { text: 'New tokens per prompt ', bold: true },
      {
        text: `${of}: ${tokensShort(sum(row => barTotal(row, 'tokens')))} new` + (read > 0 ? `, plus ${tokensShort(read)} cache reads` : '') + ` (≈${money(usd)} at API list prices)`,
        dim: true,
      },
    ]
  }

  if (view.unit === 'cacheRead') {
    return [
      { text: 'Cache reads per prompt ', bold: true },
      { text: `${of}: ${tokensShort(sum(row => barTotal(row, 'cacheRead')))} re-read from the cache, at a tenth of the input price`, dim: true },
    ]
  }

  const unattributed = sum(row => row.unattributedUsd)
  const over = sum(row => row.overUsd)
  const priced = sum(row => barTotal(row, 'usd')) - unattributed

  return [
    { text: 'API list-price equivalent per prompt ', bold: true },
    {
      text:
        `${of}: est. ${money(priced)}` +
        (unattributed >= NOISE_USD ? ` + unattributed ${money(unattributed)}` : '') +
        (view.sessionUsd === null ? '' : ` · Claude Code counts ${money(view.sessionUsd)} this session`) +
        (over >= NOISE_USD ? ` · priced ${money(over)} above Claude Code's count` : ''),
      dim: true,
    },
  ]
}

/** The band's tree, or undefined when there is nothing to show yet. */
export function drawBand(
  els: Elements,
  view: BandView,
  actions: BandActions,
  isHidden: boolean,
): RenderElement | undefined {
  const { Box, Text, Button, Link } = els

  if (isHidden) {
    return (
      <Box flexDirection="row">
        <Text dimColor>Token chart hidden (/token-anatomy) </Text>
        <Button key="show" label="Show" onPress={actions.show} />
      </Box>
    )
  }

  if (view.rows.length === 0) {
    if (view.preloaded === null) {
      return undefined
    }

    return (
      <Box flexDirection="row" flexWrap="wrap">
        <Text dimColor>{preloadedLine(view.preloaded, view.columns - 10)} </Text>
        <Button key="hide" label="Hide" onPress={actions.hide} />
      </Box>
    )
  }

  const unit = view.unit
  const shown = view.rows.slice(-barCount(view.columns))
  const cache = view.cache === undefined ? undefined : cacheText(view.cache)
  const others = otherUnits(unit)
  const buttonsWidth = others.reduce((width, item) => width + item.button.length + 5, 0) + 'Hide'.length + 4
  const unitButtons = others.flatMap(item => [
    <Button key={`unit-${item.unit}`} label={item.button} onPress={() => actions.setUnit(item.unit)} />,
    <Text> </Text>,
  ])
  const cacheSpan: Span[] = cache === undefined ? [] : [{ text: `  ${cache.text} `, color: cache.color, dim: cache.color === undefined }]
  const spans = [...titleSpans(view, shown), ...cacheSpan]
  const title = (
    <Box flexDirection="row" flexWrap="wrap">
      {spans.map(span => (
        <Text bold={span.bold} dimColor={span.dim} color={span.color}>
          {span.text}
        </Text>
      ))}
      <Text> </Text>
      {unitButtons}
      <Button key="hide" label="Hide" onPress={actions.hide} />
    </Box>
  )
  const titleRows = rowsFor(spans.reduce((width, span) => width + span.text.length, 0) + buttonsWidth, view.columns)

  // Everything but the bars, to see how many rows the bars may take.
  const preloaded = view.preloaded === null ? undefined : preloadedLine(view.preloaded, view.columns)
  const hasOver = unit === 'usd' && shown.some(row => row.overUsd >= NOISE_USD)
  const legend = SEGMENTS.filter(segment => {
    if (unit === 'tokens' && segment.key === 'cacheRead') {
      return false
    }

    if (unit === 'cacheRead' && segment.key !== 'cacheRead' && segment.key !== 'subagents') {
      return false
    }

    if (segment.key === 'subagents') {
      return shown.some(row => segmentValues(row, unit).subagents > 0)
    }

    if (segment.key === 'unattributed') {
      return unit === 'usd' && shown.some(row => row.unattributedUsd >= NOISE_USD)
    }

    return true
  })
  const context = latestContext(view.rows)
  const contextText = context === undefined ? undefined : contextLine(context, view.columns)
  const rebuiltText = rebuiltLine(shown, view.columns)
  const hasRequests = shown.some(row => row.requests !== undefined)
  const missed = shown.filter(row => (row.cacheLost ?? 0) > 0)
  const hasCacheRow = missed.length > 0 || shown.some(row => (row.cacheKept ?? 0) > 0)
  const legendText = legend.map(segment => `■ ${segment.label}  `).join('') + `list prices of ${view.pricesAsOf}`
  const linkIntro = view.columns >= 70 ? 'Every prompt, request, context and tool in detail: ' : 'Details: '
  const offerText = view.offer === undefined ? undefined : offerLine(view.offer.count, view.columns)
  const autoOfferText = view.autoOffer === true ? autoOfferLine(view.columns) : undefined
  const adviceText = view.advice === undefined ? undefined : adviceLine(view.advice, view.columns, ADVICE_BUTTON)
  // A number on each button of a hint or an offer, counted in the order drawn so no two share one: a
  // click presses it, and so does its digit typed into an empty prompt, where the terminal reports no clicks.
  let numbered = 0
  const nextNumber = (): string => String(++numbered)
  const handoffNumber = adviceText === undefined ? undefined : nextNumber()
  const offerNumbers = offerText === undefined ? undefined : { on: nextNumber(), no: nextNumber() }
  const autoOfferNumbers = autoOfferText === undefined ? undefined : { on: nextNumber(), no: nextNumber() }
  const rowsBeside =
    titleRows +
    (preloaded === undefined ? 0 : rowsFor(preloaded.length, view.columns)) +
    2 +
    (hasRequests ? 1 : 0) +
    (hasCacheRow ? 1 : 0) +
    (hasOver ? 1 : 0) +
    (rebuiltText === undefined ? 0 : rowsFor(rebuiltText.length, view.columns)) +
    (contextText === undefined ? 0 : rowsFor(contextText.length, view.columns)) +
    (adviceText === undefined ? 0 : rowsFor(adviceText.length + ADVICE_BUTTON, view.columns)) +
    (offerText === undefined ? 0 : rowsFor(offerText.length + OFFER_BUTTONS, view.columns)) +
    (autoOfferText === undefined ? 0 : rowsFor(autoOfferText.length + OFFER_BUTTONS, view.columns)) +
    rowsFor(legendText.length, view.columns) +
    (view.viewer === undefined ? 0 : 1)
  const height = Math.min(MAX_BAR_ROWS, view.maxRows - rowsBeside)

  if (height < MIN_BAR_ROWS) {
    const last = shown.at(-1)

    return (
      <Box flexDirection="row" flexWrap="wrap">
        <Text bold>{unit === 'tokens' ? 'New tokens ' : unit === 'cacheRead' ? 'Cache reads ' : 'API list-price equivalent '}</Text>
        <Text dimColor>
          last prompt {last === undefined ? '' : amount(barTotal(last, unit), unit)} · {shown.length} prompts{' '}
          {amount(
            shown.reduce((sum, row) => sum + barTotal(row, unit), 0),
            unit,
          )}
          {context === undefined
            ? ''
            : ` · context ${tokensShort(context.tokens)} (${percent(context.tokens, context.window)})`}
        </Text>
        {missed.length === 0 ? null : (
          <Text color={MISS_COLOR}>
            {' · cache missed at '}
            {missed
              .slice(-3)
              .map(row => `#${row.n}`)
              .join(', ')}
          </Text>
        )}
        {cache === undefined ? null : (
          <Text dimColor={cache.color === undefined} color={cache.color}>
            {'  '}
            {cache.text}
          </Text>
        )}
        <Text> </Text>
        {unitButtons}
        <Button key="hide" label="Hide" onPress={actions.hide} />
      </Box>
    )
  }

  const totals = shown.map(row => barTotal(row, unit))
  const tallest = totals.reduce((max, value) => Math.max(max, value), 0)
  const cells = shown.map((row, i) => barCells(segmentValues(row, unit), totals[i] ?? 0, height, tallest))
  const middle = Math.floor(height / 2)
  const axisLabel = (row: number): string => {
    const label = row === height - 1 ? amount(tallest, unit) : row === middle ? amount(tallest / 2, unit) : ''

    return `${label.padStart(AXIS - 2)} ┤`
  }
  const barRows = Array.from({ length: height }, (_, i) => height - 1 - i)
  const padded = (text: string): string => cut(text, COLUMN - 2).padEnd(COLUMN)

  return (
    <Box flexDirection="column">
      {title}
      {preloaded === undefined ? null : <Text dimColor>{preloaded}</Text>}
      {barRows.map(row => (
        <Box flexDirection="row">
          <Text dimColor mono>
            {axisLabel(row)}
          </Text>
          {cells.map(bar => {
            const key = bar[row]

            return key === undefined ? (
              <Text mono>{' '.repeat(COLUMN)}</Text>
            ) : (
              <Text mono color={colorOf(key, view.isLight)}>
                {'█'.repeat(BAR) + ' '.repeat(COLUMN - BAR)}
              </Text>
            )
          })}
        </Box>
      ))}
      <Text dimColor mono wrap="truncate">
        {' '.repeat(AXIS) + shown.map(row => padded(row.label)).join('')}
      </Text>
      <Text mono wrap="truncate">
        {' '.repeat(AXIS) + totals.map(total => padded(amount(total, unit))).join('')}
      </Text>
      {hasRequests ? (
        <Text dimColor mono wrap="truncate">
          {' '.repeat(AXIS) + shown.map(row => padded(requestLabel(row.requests))).join('')}
        </Text>
      ) : null}
      {hasCacheRow ? (
        <Box flexDirection="row">
          <Text dimColor mono>
            {(missed.length > 0 ? 'missed' : 'kept').padStart(AXIS - 2) + '  '}
          </Text>
          {shown.map(row =>
            row.cacheLost !== undefined ? (
              <Text mono color={MISS_COLOR}>
                {padded(`✗ ${tokensShort(row.cacheLost)}`)}
              </Text>
            ) : row.cacheKept !== undefined ? (
              <Text mono color={KEPT_COLOR}>
                {padded(`✓ ${tokensShort(row.cacheKept)}`)}
              </Text>
            ) : (
              <Text mono>{' '.repeat(COLUMN)}</Text>
            ),
          )}
        </Box>
      ) : null}
      {hasOver ? (
        <Text dimColor mono wrap="truncate">
          {' '.repeat(AXIS) +
            shown.map(row => padded(row.overUsd >= NOISE_USD ? `−${money(row.overUsd)}` : '')).join('')}
        </Text>
      ) : null}
      {rebuiltText === undefined ? null : <Text dimColor>{rebuiltText}</Text>}
      {contextText === undefined ? null : <Text dimColor>{contextText}</Text>}
      {adviceText === undefined || view.advice === undefined || handoffNumber === undefined ? null : (
        <Box flexDirection="row" flexWrap="wrap">
          <Text>{adviceText} </Text>
          <Button key="handoff" plain hotkey={handoffNumber} label={view.advice.hasHandoff ? 'Copy handoff' : 'Write handoff'} onPress={actions.handoff} />
        </Box>
      )}
      {offerText === undefined || offerNumbers === undefined ? null : (
        <Box flexDirection="row" flexWrap="wrap">
          <Text>{offerText} </Text>
          <Button key="keepwarm-on" plain hotkey={offerNumbers.on} label="Turn on" onPress={actions.enableKeepWarm} />
          <Text>{'  '}</Text>
          <Button key="keepwarm-no" plain hotkey={offerNumbers.no} label="No thanks" onPress={actions.declineKeepWarm} />
        </Box>
      )}
      {autoOfferText === undefined || autoOfferNumbers === undefined ? null : (
        <Box flexDirection="row" flexWrap="wrap">
          <Text>{autoOfferText} </Text>
          <Button key="autohandoff-on" plain hotkey={autoOfferNumbers.on} label="Turn on" onPress={actions.enableAutoHandoff} />
          <Text>{'  '}</Text>
          <Button key="autohandoff-no" plain hotkey={autoOfferNumbers.no} label="No thanks" onPress={actions.declineAutoHandoff} />
        </Box>
      )}
      <Box flexDirection="row" flexWrap="wrap">
        {legend.flatMap(segment => [
          <Text color={colorOf(segment.key, view.isLight)}>■</Text>,
          <Text>{` ${segment.label}  `}</Text>,
        ])}
        <Text dimColor>list prices of {view.pricesAsOf}</Text>
      </Box>
      {view.viewer === undefined ? null : (
        <Box flexDirection="row">
          <Text dimColor>{linkIntro}</Text>
          <Link href={view.viewer.href} label="viewer.html" />
        </Box>
      )}
    </Box>
  )
}

/** `file:///…/viewer.html#<session>` for a folder on this machine. */
export function viewerHref(logDir: string, sessionId: string): string {
  const path = `${logDir}/viewer.html`
  const prefix = path.startsWith('/') ? 'file://' : 'file:///'

  return `${prefix}${encodeURI(path).replace(/#/g, '%23').replace(/\?/g, '%3F')}#${encodeURIComponent(sessionId)}`
}
