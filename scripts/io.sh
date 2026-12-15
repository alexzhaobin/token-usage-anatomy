#!/bin/sh
# token-usage-anatomy: file helper for macOS and Linux.
#
# The hooks module cannot append to a file or read part of one (its file
# API reads and writes whole files of up to 4 MiB), so hooks/io.ts runs this
# script for those two jobs. Every path and number arrives as its own
# argument; nothing is ever pasted into a command string.
#
#   io.sh assistant <file> <byte offset>
#       Prints one tab-separated line per assistant response in a Claude Code
#       transcript, from <byte offset> on: sidechain (1/0), request id,
#       input, cache creation, cache read, output, thinking tokens, 5-minute
#       writes, 1-hour writes, speed, inference geo, the line's time, the
#       model. A field the response lacks prints as "-". Nothing else from
#       the transcript is printed.
#
#   io.sh titles <file>
#       Prints the transcript's title lines (generated and /rename titles).
#
#   io.sh digest <file>
#       Prints what the new-chat hint learns from a past transcript, one
#       tab-separated line per event of the main conversation (subagents
#       left out): A for a response (time, request id, input, cache
#       creation, cache read, output, thinking tokens, 5-minute writes,
#       1-hour writes, speed, inference geo, model, and 1 where the line
#       holds a tool call, else 0), T for a Read, Edit, MultiEdit, Write
#       or NotebookEdit call in it (tool, file path, offset, limit, pages),
#       P for a turn's start (time, its origin: human for a prompt the person
#       typed, else peer, task_notification and the like; the text, as the
#       transcript escapes it, of a typed prompt only), I for an interrupt
#       (time), C for a compaction (time).
#       "-" for a missing field. hooks/digest.ts prints the same lines for
#       a transcript small enough to read whole.
#
#   io.sh append <file>
#       Appends standard input to <file>, creating its folder first.

set -eu

command=${1:-}

case "$command" in
  assistant)
    file=$2
    offset=$3
    case "$offset" in
      '' | *[!0-9]*)
        echo "io.sh: the offset must be a whole number" >&2
        exit 2
        ;;
    esac

    tail -c +"$((offset + 1))" -- "$file" | awk '
      # The value of "name":<digits> in s, or "-".
      function number(s, name) {
        if (match(s, "\"" name "\":[0-9]+")) {
          return substr(s, RSTART + length(name) + 3, RLENGTH - length(name) - 3)
        }
        return "-"
      }
      # The value of "name":"<text>" in s, or "-".
      function text(s, name) {
        if (match(s, "\"" name "\":\"[^\"]*\"")) {
          return substr(s, RSTART + length(name) + 4, RLENGTH - length(name) - 5)
        }
        return "-"
      }
      # The time the line was written: its last "timestamp".
      function stamp(s,    found) {
        found = "-"
        while (match(s, "\"timestamp\":\"[^\"]*\"")) {
          found = substr(s, RSTART + 13, RLENGTH - 14)
          s = substr(s, RSTART + RLENGTH)
        }
        return found
      }
      index($0, "\"type\":\"assistant\"") > 0 && index($0, "\"requestId\":\"") > 0 {
        # The response usage is the last "usage" object on the line; its own
        # counts come before its "iterations", so the first match of each
        # name after it is the one wanted. The request id follows it too.
        rest = $0
        at = 0
        while ((i = index(rest, "\"usage\":{")) > 0) {
          at += i
          rest = substr(rest, i + 1)
        }
        if (at == 0) next
        usage = substr($0, at)
        side = index($0, "\"isSidechain\":true") > 0 ? "1" : "0"
        # The first "model" on the line is the model that answered.
        printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", side, text(usage, "requestId"),
          number(usage, "input_tokens"), number(usage, "cache_creation_input_tokens"),
          number(usage, "cache_read_input_tokens"), number(usage, "output_tokens"),
          number(usage, "thinking_tokens"), number(usage, "ephemeral_5m_input_tokens"),
          number(usage, "ephemeral_1h_input_tokens"), text(usage, "speed"),
          text(usage, "inference_geo"), stamp($0), text($0, "model")
      }
    '
    ;;

  titles)
    file=$2
    grep -E '^\{"type":"(ai-title|custom-title)"' -- "$file" || true
    ;;

  digest)
    file=$2
    awk '
      # A quoted string field as the transcript escapes it: no unescaped quote inside.
      function quoted(s, name) {
        if (match(s, "\"" name "\":\"[^\"\\\\]*(\\\\.[^\"\\\\]*)*\"")) {
          return substr(s, RSTART + length(name) + 4, RLENGTH - length(name) - 5)
        }
        return "-"
      }
      function number(s, name) {
        if (match(s, "\"" name "\":[0-9]+")) {
          return substr(s, RSTART + length(name) + 3, RLENGTH - length(name) - 3)
        }
        return "-"
      }
      # The time the line was written: its last "timestamp".
      function stamp(s,    found) {
        found = "-"
        while (match(s, "\"timestamp\":\"[^\"]*\"")) {
          found = substr(s, RSTART + 13, RLENGTH - 14)
          s = substr(s, RSTART + RLENGTH)
        }
        return found
      }
      substr($0, 1, 20) == "{\"type\":\"api-request" { next }
      {
        # The first "isSidechain" on a line is its own; subagents are left out.
        if (!match($0, "\"isSidechain\":(true|false)")) next
        if (substr($0, RSTART + 14, 4) == "true") next
      }
      index($0, "\"type\":\"system\"") > 0 && index($0, "\"subtype\":\"compact_boundary\"") > 0 {
        printf "C\t%s\n", stamp($0)
        next
      }
      index($0, "\"type\":\"assistant\"") > 0 && index($0, "\"requestId\":\"") > 0 {
        # The response usage is the last "usage" object on the line, as for assistant.
        rest = $0
        at = 0
        while ((i = index(rest, "\"usage\":{")) > 0) {
          at += i
          rest = substr(rest, i + 1)
        }
        if (at == 0) next
        usage = substr($0, at)
        t = index($0, "\"type\":\"tool_use\"")
        # The first "model" on the line is the model that answered.
        printf "A\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", stamp($0), quoted(usage, "requestId"), number(usage, "input_tokens"),
          number(usage, "cache_creation_input_tokens"), number(usage, "cache_read_input_tokens"), number(usage, "output_tokens"),
          number(usage, "thinking_tokens"), number(usage, "ephemeral_5m_input_tokens"), number(usage, "ephemeral_1h_input_tokens"),
          quoted(usage, "speed"), quoted(usage, "inference_geo"), quoted($0, "model"), (t > 0 && t < at) ? "1" : "0"
        if (t > 0 && t < at) {
          tool = substr($0, t, at - t)
          name = quoted(tool, "name")
          if (name == "Read" || name == "Edit" || name == "MultiEdit" || name == "Write" || name == "NotebookEdit") {
            path = quoted(tool, "file_path")
            if (path == "-") path = quoted(tool, "notebook_path")
            printf "T\t%s\t%s\t%s\t%s\t%s\n", name, path, number(tool, "offset"), number(tool, "limit"), quoted(tool, "pages")
          }
        }
        next
      }
      index($0, "\"type\":\"user\"") > 0 {
        origin = quoted($0, "turnOrigin")
        # A notice from a background task that names no origin starts a turn too.
        if (origin == "-" && index($0, "\"content\":\"<task-notification>") > 0) origin = "task_notification"
        if (origin != "-") {
          if (origin == "human" && (index($0, "\"isMeta\":true") > 0 || index($0, "\"isCompactSummary\":true") > 0)) next
          # The text only of what the person typed: other turns are not read.
          text = "-"
          if (origin == "human") {
            text = quoted($0, "content")
            if (text == "-" && match($0, "\"type\":\"text\",\"text\":\"[^\"\\\\]*(\\\\.[^\"\\\\]*)*\"")) {
              text = substr($0, RSTART + 22, RLENGTH - 23)
            }
          }
          printf "P\t%s\t%s\t%s\n", stamp($0), origin, text
        } else if (index($0, "[Request interrupted by user") > 0) {
          printf "I\t%s\n", stamp($0)
        }
      }
    ' < "$file"
    ;;

  append)
    file=$2
    mkdir -p -- "$(dirname -- "$file")"
    cat >> "$file"
    ;;

  *)
    echo "usage: io.sh assistant <file> <offset> | titles <file> | digest <file> | append <file>" >&2
    exit 2
    ;;
esac
