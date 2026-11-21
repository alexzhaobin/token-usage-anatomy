// The viewer page's two switches: keep-warm and the automatic handoff.
//
// A page opened from disk cannot reach Claude Code. So the page writes what
// the person asked for to a file in the log folder, which every session
// reads, and the mod writes the settings as they stand to a script the page
// loads.
//
//   <logDir>/settings-request.json   written by viewer.html, read here
//   <logDir>/settings.js             window.TUA_SETTINGS, written here

import { scriptString } from './logbook'

export const REQUEST_FILE = 'settings-request.json'
export const SETTINGS_FILE = 'settings.js'

/** How often a session looks for a request from the page. */
export const REQUEST_EVERY_MS = 5_000

/** One thing asked for, and when (the page's clock, compared only with other requests' times). */
export type Asked<T> = { value: T; at: number }

/** What the page asked for: each setting on its own, so a change to one never repeats an old change to the other. */
export type SettingsRequest = {
  keepWarm?: Asked<number>
  autoHandoff?: Asked<boolean>
}

function asked<T>(entry: unknown, isValue: (value: unknown) => value is T): Asked<T> | undefined {
  if (typeof entry !== 'object' || entry === null) {
    return undefined
  }

  const { value, at } = entry as { value?: unknown; at?: unknown }

  return isValue(value) && typeof at === 'number' && Number.isFinite(at) && at > 0 ? { value, at } : undefined
}

/** Reads the request file. Anything it does not understand is left out: the file is the page's, not ours. */
export function parseRequest(text: string): SettingsRequest {
  let parsed: unknown

  try {
    parsed = JSON.parse(text)
  } catch {
    return {}
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return {}
  }

  const { keepWarm, autoHandoff } = parsed as { keepWarm?: unknown; autoHandoff?: unknown }
  const count = asked(keepWarm, (value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0)
  const auto = asked(autoHandoff, (value): value is boolean => typeof value === 'boolean')

  return {
    ...(count === undefined ? {} : { keepWarm: count }),
    ...(auto === undefined ? {} : { autoHandoff: auto }),
  }
}

/** The settings as they stand, for the page. */
export function settingsScript(settings: { keepWarm: number; autoHandoff: boolean }): string {
  return `window.TUA_SETTINGS = JSON.parse(${scriptString(JSON.stringify({ keepWarm: settings.keepWarm, autoHandoff: settings.autoHandoff }))});\n`
}
