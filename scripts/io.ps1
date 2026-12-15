# token-usage-anatomy: file helper for Windows (Windows PowerShell 5.1 or
# PowerShell 7).
#
# The hooks module cannot append to a file or read part of one (its file
# API reads and writes whole files of up to 4 MiB), so hooks/io.ts runs this
# script for those two jobs, with -File and each path and number as its own
# argument; nothing is ever pasted into a command string. It does exactly
# what scripts/io.sh does on macOS and Linux:
#
#   io.ps1 assistant <file> <byte offset>
#       One tab-separated line per assistant response in a Claude Code
#       transcript, from <byte offset> on: sidechain (1/0), request id,
#       input, cache creation, cache read, output, thinking tokens, 5-minute
#       writes, 1-hour writes, speed, inference geo, the line's time, the
#       model; "-" for a missing field.
#
#   io.ps1 titles <file>
#       The transcript's title lines (generated and /rename titles).
#
#   io.ps1 digest <file>
#       What the new-chat hint learns from a past transcript, one line per
#       event of the main conversation: A (response), T (file tool call),
#       P (a turn's start), I (interrupt), C (compaction), as io.sh prints them.
#
#   io.ps1 append <file>
#       Appends standard input to <file>, creating its folder first.

param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Command,
  [Parameter(Mandatory = $true, Position = 1)][string]$File,
  [Parameter(Position = 2)][long]$Offset = 0
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8

function Get-Number([string]$Text, [string]$Name) {
  $m = [regex]::Match($Text, '"' + $Name + '":([0-9]+)')
  if ($m.Success) { return $m.Groups[1].Value }
  return '-'
}

function Get-Text([string]$Text, [string]$Name) {
  $m = [regex]::Match($Text, '"' + $Name + '":"([^"]*)"')
  if ($m.Success) { return $m.Groups[1].Value }
  return '-'
}

function Get-Quoted([string]$Text, [string]$Name) {
  # A string field as the transcript escapes it: no unescaped quote inside.
  $m = [regex]::Match($Text, '"' + $Name + '":"([^"\\]*(?:\\.[^"\\]*)*)"')
  if ($m.Success) { return $m.Groups[1].Value }
  return '-'
}

function Get-Stamp([string]$Text) {
  # The line's own time: the last "timestamp" on it.
  $all = [regex]::Matches($Text, '"timestamp":"([^"]*)"')
  if ($all.Count -gt 0) { return $all[$all.Count - 1].Groups[1].Value }
  return '-'
}

$fileTools = @('Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit')

function Open-Shared([string]$Path) {
  # Claude Code keeps writing the transcript: open it read-only, shared.
  return [System.IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
}

switch ($Command) {
  'assistant' {
    $stream = Open-Shared $File
    try {
      [void]$stream.Seek($Offset, 'Begin')
      $reader = New-Object System.IO.StreamReader($stream, $utf8)
      $out = New-Object System.Text.StringBuilder
      while ($null -ne ($line = $reader.ReadLine())) {
        if (-not $line.Contains('"type":"assistant"') -or -not $line.Contains('"requestId":"')) { continue }
        # The response usage is the last "usage" object on the line; its own
        # counts come before its "iterations", so the first match of each
        # name after it is the one wanted. The request id follows it too.
        $at = $line.LastIndexOf('"usage":{')
        if ($at -lt 0) { continue }
        $usage = $line.Substring($at)
        $side = if ($line.Contains('"isSidechain":true')) { '1' } else { '0' }
        $fields = @(
          $side,
          (Get-Text $usage 'requestId'),
          (Get-Number $usage 'input_tokens'),
          (Get-Number $usage 'cache_creation_input_tokens'),
          (Get-Number $usage 'cache_read_input_tokens'),
          (Get-Number $usage 'output_tokens'),
          (Get-Number $usage 'thinking_tokens'),
          (Get-Number $usage 'ephemeral_5m_input_tokens'),
          (Get-Number $usage 'ephemeral_1h_input_tokens'),
          (Get-Text $usage 'speed'),
          (Get-Text $usage 'inference_geo'),
          (Get-Stamp $line),
          # The first "model" on the line is the model that answered.
          (Get-Text $line 'model')
        )
        [void]$out.Append(($fields -join "`t")).Append("`n")
      }
      [Console]::Out.Write($out.ToString())
    } finally {
      $stream.Dispose()
    }
  }

  'titles' {
    $stream = Open-Shared $File
    try {
      $reader = New-Object System.IO.StreamReader($stream, $utf8)
      $out = New-Object System.Text.StringBuilder
      while ($null -ne ($line = $reader.ReadLine())) {
        if ($line -match '^\{"type":"(ai-title|custom-title)"') { [void]$out.Append($line).Append("`n") }
      }
      [Console]::Out.Write($out.ToString())
    } finally {
      $stream.Dispose()
    }
  }

  'digest' {
    $stream = Open-Shared $File
    try {
      $reader = New-Object System.IO.StreamReader($stream, $utf8)
      $out = New-Object System.Text.StringBuilder
      while ($null -ne ($line = $reader.ReadLine())) {
        if ($line.StartsWith('{"type":"api-request')) { continue }
        # The first "isSidechain" on a line is its own; subagents are left out.
        $side = [regex]::Match($line, '"isSidechain":(true|false)')
        if (-not $side.Success -or $side.Groups[1].Value -eq 'true') { continue }
        if ($line.Contains('"type":"system"') -and $line.Contains('"subtype":"compact_boundary"')) {
          [void]$out.Append("C`t" + (Get-Stamp $line)).Append("`n")
          continue
        }
        if ($line.Contains('"type":"assistant"') -and $line.Contains('"requestId":"')) {
          # The response usage is the last "usage" object on the line, as for assistant.
          $at = $line.LastIndexOf('"usage":{')
          if ($at -lt 0) { continue }
          $usage = $line.Substring($at)
          $t = $line.IndexOf('"type":"tool_use"')
          $hasTool = if ($t -ge 0 -and $t -lt $at) { '1' } else { '0' }
          $fields = @(
            'A',
            (Get-Stamp $line),
            (Get-Quoted $usage 'requestId'),
            (Get-Number $usage 'input_tokens'),
            (Get-Number $usage 'cache_creation_input_tokens'),
            (Get-Number $usage 'cache_read_input_tokens'),
            (Get-Number $usage 'output_tokens'),
            (Get-Number $usage 'thinking_tokens'),
            (Get-Number $usage 'ephemeral_5m_input_tokens'),
            (Get-Number $usage 'ephemeral_1h_input_tokens'),
            (Get-Quoted $usage 'speed'),
            (Get-Quoted $usage 'inference_geo'),
            # The first "model" on the line is the model that answered.
            (Get-Quoted $line 'model'),
            $hasTool
          )
          [void]$out.Append(($fields -join "`t")).Append("`n")
          if ($t -ge 0 -and $t -lt $at) {
            $tool = $line.Substring($t, $at - $t)
            $name = Get-Quoted $tool 'name'
            if ($fileTools -ccontains $name) {
              $path = Get-Quoted $tool 'file_path'
              if ($path -eq '-') { $path = Get-Quoted $tool 'notebook_path' }
              $fields = @('T', $name, $path, (Get-Number $tool 'offset'), (Get-Number $tool 'limit'), (Get-Quoted $tool 'pages'))
              [void]$out.Append(($fields -join "`t")).Append("`n")
            }
          }
          continue
        }
        if ($line.Contains('"type":"user"')) {
          $origin = Get-Quoted $line 'turnOrigin'
          # A background task's notice that names no origin starts a turn too.
          if ($origin -eq '-' -and $line.Contains('"content":"<task-notification>')) { $origin = 'task_notification' }
          if ($origin -ne '-') {
            if ($origin -ceq 'human' -and ($line.Contains('"isMeta":true') -or $line.Contains('"isCompactSummary":true'))) { continue }
            # The text only of what the person typed: other turns are not read.
            $text = '-'
            if ($origin -ceq 'human') {
              $text = Get-Quoted $line 'content'
              if ($text -eq '-') {
                $m = [regex]::Match($line, '"type":"text","text":"([^"\\]*(?:\\.[^"\\]*)*)"')
                if ($m.Success) { $text = $m.Groups[1].Value }
              }
            }
            [void]$out.Append("P`t" + (Get-Stamp $line) + "`t" + $origin + "`t" + $text).Append("`n")
          } elseif ($line.Contains('[Request interrupted by user')) {
            [void]$out.Append("I`t" + (Get-Stamp $line)).Append("`n")
          }
        }
      }
      [Console]::Out.Write($out.ToString())
    } finally {
      $stream.Dispose()
    }
  }

  'append' {
    [Console]::InputEncoding = $utf8
    $text = [Console]::In.ReadToEnd()
    $folder = [System.IO.Path]::GetDirectoryName($File)
    if ($folder) { [void][System.IO.Directory]::CreateDirectory($folder) }
    [System.IO.File]::AppendAllText($File, $text, $utf8)
  }

  default {
    [Console]::Error.WriteLine('usage: io.ps1 assistant <file> <offset> | titles <file> | digest <file> | append <file>')
    exit 2
  }
}
