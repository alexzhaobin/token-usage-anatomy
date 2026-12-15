// Past transcripts, for the new-chat hint to learn from. Pure: io.ts runs
// the helper for a transcript too large to read whole.
//
// A transcript is first cut down to a digest, one tab-separated line per
// event of the main conversation, the same lines scripts/io.sh and io.ps1
// print with their `digest` command:
//
//   A  time  request id  input  cache creation  cache read  output   a response, and then what
//      thinking  5m writes  1h writes  speed  geo  model  tool        rebuilding a prompt needs:
//                                                                    thinking tokens, the cache
//                                                                    write split, speed, where it
//                                                                    ran, the model, and 1 where
//                                                                    the line holds a tool call
//   T  tool  file path  offset  limit  pages                         a file tool call in it
//   P  time  origin  text, as the transcript escapes it              a turn's start: typed (human),
//                                                                    or from elsewhere (peer, task_notification…),
//                                                                    the text of a typed one only
//   I  time                                                          an interrupt
//   C  time                                                          a compaction
//
// The digest is then summed up like a session's log rows (profile.ts): per
// prompt its context, requests, the gap before it and its slip signs. The
// prompt's text is read only to tell a correction or a handoff, and kept
// nowhere. history.ts reads the same digest to rebuild the prompts the mod
// did not record.

import { isCorrection, isFromHandoff } from './profile'
import type { PromptPoint, SessionSummary } from './profile'

const FILE_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'])
const WRITING_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

/** A string field as the transcript escapes it: no unescaped quote inside. */
function quoted(text: string, name: string): string {
  const match = new RegExp(`"${name}":"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`).exec(text)

  return match?.[1] ?? '-'
}

function number(text: string, name: string): string {
  return new RegExp(`"${name}":([0-9]+)`).exec(text)?.[1] ?? '-'
}

/** The line's own time: the last "timestamp" on it. */
function stamp(text: string): string {
  let found = '-'

  for (const match of text.matchAll(/"timestamp":"([^"]*)"/g)) {
    found = match[1] ?? '-'
  }

  return found
}

/** One transcript line's digest lines; none for a line the hint does not need. */
function digestLine(line: string): string[] {
  if (line.startsWith('{"type":"api-request')) {
    return []
  }

  // The first "isSidechain" on a line is its own; subagents are left out.
  const side = /"isSidechain":(true|false)/.exec(line)

  if (side === null || side[1] === 'true') {
    return []
  }

  if (line.includes('"type":"system"') && line.includes('"subtype":"compact_boundary"')) {
    return [`C\t${stamp(line)}`]
  }

  if (line.includes('"type":"assistant"') && line.includes('"requestId":"')) {
    // The response usage is the last "usage" object on the line.
    const at = line.lastIndexOf('"usage":{')

    if (at < 0) {
      return []
    }

    const usage = line.slice(at)
    const t = line.indexOf('"type":"tool_use"')
    const out = [
      [
        'A',
        stamp(line),
        quoted(usage, 'requestId'),
        number(usage, 'input_tokens'),
        number(usage, 'cache_creation_input_tokens'),
        number(usage, 'cache_read_input_tokens'),
        number(usage, 'output_tokens'),
        number(usage, 'thinking_tokens'),
        number(usage, 'ephemeral_5m_input_tokens'),
        number(usage, 'ephemeral_1h_input_tokens'),
        quoted(usage, 'speed'),
        quoted(usage, 'inference_geo'),
        // The first "model" on a response's line is the model that answered.
        quoted(line, 'model'),
        t >= 0 && t < at ? '1' : '0',
      ].join('\t'),
    ]

    if (t >= 0 && t < at) {
      const tool = line.slice(t, at)
      const name = quoted(tool, 'name')

      if (FILE_TOOLS.has(name)) {
        const path = quoted(tool, 'file_path')
        out.push(['T', name, path === '-' ? quoted(tool, 'notebook_path') : path, number(tool, 'offset'), number(tool, 'limit'), quoted(tool, 'pages')].join('\t'))
      }
    }

    return out
  }

  if (line.includes('"type":"user"')) {
    // A background task's notice that names no origin starts a turn too.
    const named = quoted(line, 'turnOrigin')
    const origin = named === '-' && line.includes('"content":"<task-notification>') ? 'task_notification' : named

    if (origin !== '-') {
      if (origin === 'human' && (line.includes('"isMeta":true') || line.includes('"isCompactSummary":true'))) {
        return []
      }

      // The text only of what the person typed: other turns are not read.
      let text = '-'

      if (origin === 'human') {
        text = quoted(line, 'content')

        if (text === '-') {
          text = /"type":"text","text":"([^"\\]*(?:\\.[^"\\]*)*)"/.exec(line)?.[1] ?? '-'
        }
      }

      return [`P\t${stamp(line)}\t${origin}\t${text}`]
    }

    if (line.includes('[Request interrupted by user')) {
      return [`I\t${stamp(line)}`]
    }
  }

  return []
}

/** The digest of a whole transcript, as the helper prints it. */
export function digestTranscript(text: string): string {
  const lines = text.split('\n').flatMap(digestLine)

  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}

/** A prompt's text from its escaped form; as much as can be read of a broken one. */
function unescape(text: string): string {
  try {
    return JSON.parse(`"${text}"`) as string
  } catch {
    return text.replace(/\\n/g, '\n').replace(/\\"/g, '"')
  }
}

const timeOf = (text: string | undefined): number | undefined => {
  const ms = text === undefined || text === '-' ? NaN : Date.parse(text)

  return Number.isFinite(ms) ? ms : undefined
}

const count = (text: string | undefined): number => (text !== undefined && /^\d+$/.test(text) ? Number(text) : 0)

type Open = PromptPoint & { at?: number; text: string; repeats: number; aborted: boolean; seen: number }

/**
 * A transcript's digest summed up like a session's log rows. A prompt is
 * counted once a response follows it, as the mod numbers prompts; what was
 * loaded before the first prompt is taken as the first request's context.
 */
export function summariseDigest(digest: string, mtimeMs: number, handoffs: readonly string[]): SessionSummary {
  const summary: SessionSummary = { mtimeMs, prompts: [] }
  const requests = new Set<string>()
  const reads = new Set<string>()
  let pending: { at?: number; text: string } | undefined
  let current: Open | undefined
  let lastResponseAt: number | undefined
  let n = 0

  const close = () => {
    if (current === undefined) {
      return
    }

    const slip = current.repeats + (current.n > 1 && isCorrection(current.text) ? 1 : 0) + (current.aborted ? 1 : 0)
    summary.prompts.push({
      n: current.n,
      ...(current.context === undefined ? {} : { context: current.context }),
      ...(current.idleMs === undefined ? {} : { idleMs: current.idleMs }),
      requests: current.seen,
      slip,
    })
    current = undefined
  }

  for (const line of digest.split(/\r?\n/)) {
    const fields = line.split('\t')

    switch (fields[0]) {
      case 'P':
        // A turn the person did not type has no text to judge.
        pending = { at: timeOf(fields[1]), text: fields[2] === 'human' ? unescape(fields.slice(3).join('\t')) : '' }
        break

      case 'A': {
        const id = fields[2] ?? ''
        const context = count(fields[3]) + count(fields[4]) + count(fields[5])

        if (id === '-' || id === '' || requests.has(id)) {
          break
        }

        requests.add(id)
        const at = timeOf(fields[1])

        if (pending !== undefined) {
          close()
          n += 1
          current = { n, text: pending.text, repeats: 0, aborted: false, seen: 0 }

          if (pending.at !== undefined && lastResponseAt !== undefined) {
            current.idleMs = Math.max(0, pending.at - lastResponseAt)
          }

          if (n === 1) {
            summary.preloaded = context

            if (isFromHandoff(pending.text, handoffs)) {
              summary.fromHandoff = true
            }
          }

          pending = undefined
        }

        if (current !== undefined) {
          current.seen += 1

          if (context > 0) {
            current.context = context
          }
        }

        lastResponseAt = at ?? lastResponseAt
        break
      }

      case 'T': {
        const [, tool = '', path = '-', offset = '-', limit = '-', pages = '-'] = fields

        if (path === '-') {
          break
        }

        if (WRITING_TOOLS.has(tool)) {
          for (const key of [...reads]) {
            if (key.startsWith(`${path}\n`)) {
              reads.delete(key)
            }
          }
        } else if (tool === 'Read') {
          const key = `${path}\n${[offset, limit, pages].map(part => (part === '-' ? '' : part)).join(':')}`

          if (reads.has(key) && current !== undefined) {
            current.repeats += 1
          }

          reads.add(key)
        }

        break
      }

      case 'I':
        if (current !== undefined && pending === undefined) {
          current.aborted = true
        }

        break

      case 'C':
        reads.clear()
        break
    }
  }

  close()

  return summary
}
