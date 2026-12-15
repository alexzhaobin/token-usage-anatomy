#!/usr/bin/env node
// Checks the new-chat hint's assumptions against your own history, the way
// doc/new-chat-advice.md describes. Reads only files on this computer and
// writes nothing: it prints tables.
//
//   node --experimental-strip-types --no-warnings scripts/analyse-history.mjs
//
// 1. Cost by context size, from the mod's own logs (~/.claude/token-usage-anatomy):
//    does a prompt cost more in a bigger context, and is that the re-reading
//    or more work per prompt?
// 2. Slip signs by context size and prompt number, from Claude Code's
//    transcripts (~/.claude/projects): repeat reads (and how far back the
//    earlier read was), corrections and interrupts. Logistic regression tells
//    context size from session length; sessions held out from each fit test
//    whether anything predicts the signs better than one rate for all.
//
// Transcripts are digested by the helper (scripts/io.sh, or io.ps1 on
// Windows), and each digest summed up as hooks/digest.ts does, plus how far
// back each repeat read's earlier read was. No npm dependencies.

import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isCorrection } from '../hooks/profile.ts'

const scripts = dirname(fileURLToPath(import.meta.url))
const home = homedir()
const k = n => `${Math.round(n / 1000)}k`
const pct = (n, digits = 0) => `${(n * 100).toFixed(digits)}%`
const pad = (text, width) => String(text).padStart(width)
const median = list => {
  const sorted = [...list].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? NaN : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// ---------------------------------------------------------------- 1. cost

function costByContext() {
  const dir = join(home, '.claude', 'token-usage-anatomy')
  const rows = []

  for (const name of safeList(dir).filter(file => file.endsWith('.jsonl'))) {
    for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (row.kind !== 'prompt' || !row.requests || !row.contextTokens) continue
      const steps = row.contextByStep?.length ? row.contextByStep : [row.contextTokens]
      const w5 = row.cacheWrite5mTokens ?? 0
      const w1 = row.cacheWrite1hTokens ?? 0
      const otherWrite = Math.max(0, (row.cacheCreationTokens ?? 0) - w5 - w1)
      const read = row.cacheReadTokens ?? 0
      const input = row.inputTokens ?? 0
      const output = row.outputTokens ?? 0
      // In input-price units: the same price ratios hold for every current Claude model.
      const cost = input + 0.1 * read + 1.25 * (w5 + otherWrite) + 2 * w1 + 5 * output
      rows.push({
        context: steps.reduce((sum, step) => sum + step, 0) / steps.length,
        requests: row.requests,
        tokens: input + read + w5 + w1 + otherWrite + output,
        cost,
        reading: 0.1 * read,
        output,
      })
    }
  }

  console.log(`\n1. COST BY CONTEXT SIZE (mod logs: ${rows.length} prompts)`)
  if (rows.length === 0) return console.log('   No logged prompts yet.')
  console.log('   Cost is in input-token units: cache read 0.1, 5-minute write 1.25, 1-hour write 2, output 5.')
  console.log(`   ${pad('context', 10)} ${pad('prompts', 7)} ${pad('requests', 8)} ${pad('output', 7)} ${pad('tokens', 8)} ${pad('cost', 7)} ${pad('x first', 7)} ${pad('re-reading', 10)}`)
  let first
  for (const [low, high] of bands([0, 50e3, 100e3, 150e3, 200e3, 300e3, 400e3, Infinity])) {
    const group = rows.filter(row => row.context >= low && row.context < high)
    if (group.length < 10) continue
    const cost = group.reduce((sum, row) => sum + row.cost, 0) / group.length
    first ??= cost
    const reading = group.reduce((sum, row) => sum + row.reading, 0) / group.reduce((sum, row) => sum + row.cost, 0)
    console.log(
      `   ${pad(range(low, high), 10)} ${pad(group.length, 7)} ${pad(median(group.map(row => row.requests)), 8)} ${pad(k(median(group.map(row => row.output))), 7)} ${pad(`${(median(group.map(row => row.tokens)) / 1e6).toFixed(1)}M`, 8)} ${pad(k(cost), 7)} ${pad(`${(cost / first).toFixed(1)}x`, 7)} ${pad(pct(reading), 10)}`,
    )
  }
  // Cost per request against context: least squares.
  const xs = rows.map(row => row.context)
  const ys = rows.map(row => row.cost / row.requests)
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length
  const my = ys.reduce((a, b) => a + b, 0) / ys.length
  const slope = xs.reduce((sum, x, i) => sum + (x - mx) * (ys[i] - my), 0) / xs.reduce((sum, x) => sum + (x - mx) ** 2, 0)
  console.log(`   Requests and output are medians, cost a mean. Cost per request ~ ${k(my - slope * mx)} + ${slope.toFixed(3)} x context.`)
}

// ---------------------------------------------------------------- 2. slip signs

const WRITING_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

function digestOf(path) {
  const argv =
    platform() === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(scripts, 'io.ps1'), 'digest', path]]
      : ['sh', [join(scripts, 'io.sh'), 'digest', path]]
  const run = spawnSync(argv[0], argv[1], { encoding: 'utf8', maxBuffer: 1 << 30 })
  if (run.status !== 0) throw new Error(`digest failed for ${path}: ${run.stderr}`)
  return run.stdout
}

const textOf = text => {
  try {
    return JSON.parse(`"${text}"`)
  } catch {
    return text
  }
}

/** As summariseDigest in hooks/digest.ts, keeping each sign apart and how far back each repeat read's earlier read was. */
function promptsOf(digest) {
  const prompts = []
  const requests = new Set()
  const reads = new Map()
  let pending
  let current
  let lastContext = 0
  let n = 0

  for (const line of digest.split(/\r?\n/)) {
    const fields = line.split('\t')
    switch (fields[0]) {
      case 'P':
        pending = { text: fields[2] === 'human' ? textOf(fields.slice(3).join('\t')) : '' }
        break
      case 'A': {
        const id = fields[2] ?? ''
        const context = [3, 4, 5].reduce((sum, i) => sum + (Number(fields[i]) || 0), 0)
        if (id === '-' || id === '' || requests.has(id)) break
        requests.add(id)
        if (pending !== undefined) {
          n += 1
          current = { n, gaps: [], correction: n > 1 && isCorrection(pending.text), aborted: false }
          prompts.push(current)
          pending = undefined
        }
        if (context > 0) {
          lastContext = context
          if (current) current.context = context
        }
        break
      }
      case 'T': {
        const [, tool = '', path = '-', offset = '-', limit = '-', pages = '-'] = fields
        if (path === '-') break
        if (WRITING_TOOLS.has(tool)) {
          for (const key of [...reads.keys()]) if (key.startsWith(`${path}\n`)) reads.delete(key)
        } else if (tool === 'Read') {
          const key = `${path}\n${[offset, limit, pages].map(part => (part === '-' ? '' : part)).join(':')}`
          if (reads.has(key) && current) current.gaps.push(lastContext - reads.get(key))
          reads.set(key, lastContext)
        }
        break
      }
      case 'I':
        if (current && pending === undefined) current.aborted = true
        break
      case 'C':
        reads.clear()
        break
    }
  }
  return prompts.filter(prompt => prompt.context !== undefined)
}

/** Logistic regression by Newton steps, a light ridge; returns weights and their standard errors. */
function logistic(xs, ys) {
  const size = xs[0].length
  let w = new Array(size).fill(0)
  let hessian
  for (let step = 0; step < 50; step++) {
    const gradient = new Array(size).fill(0)
    hessian = Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => (i === j ? 1e-3 : 0)))
    xs.forEach((x, row) => {
      const mu = 1 / (1 + Math.exp(-x.reduce((sum, v, i) => sum + v * w[i], 0)))
      for (let i = 0; i < size; i++) {
        gradient[i] += x[i] * (ys[row] - mu)
        for (let j = 0; j < size; j++) hessian[i][j] += x[i] * x[j] * mu * (1 - mu)
      }
    })
    gradient.forEach((_, i) => (gradient[i] -= 1e-3 * w[i]))
    const move = solve(hessian, gradient)
    w = w.map((v, i) => v + move[i])
    if (Math.max(...move.map(Math.abs)) < 1e-9) break
  }
  const errors = w.map((_, i) => Math.sqrt(solve(hessian, w.map((__, j) => (i === j ? 1 : 0)))[i]))
  return { w, errors }
}

function solve(matrix, vector) {
  const size = vector.length
  const a = matrix.map((row, i) => [...row, vector[i]])
  for (let col = 0; col < size; col++) {
    const pivot = a.slice(col).reduce((best, row, i) => (Math.abs(row[col]) > Math.abs(a[best][col]) ? col + i : best), col)
    ;[a[col], a[pivot]] = [a[pivot], a[col]]
    for (let row = 0; row < size; row++) {
      if (row === col) continue
      const factor = a[row][col] / a[col][col]
      for (let j = col; j <= size; j++) a[row][j] -= factor * a[col][j]
    }
  }
  return a.map((row, i) => row[size] / row[i])
}

const FEATURES = {
  context: p => [1, p.context / 1e5],
  'prompt no.': p => [1, Math.log(p.n)],
  'context + prompt no.': p => [1, p.context / 1e5, Math.log(p.n)],
}

function oddsRatios(points, sign) {
  const ys = points.map(sign)
  const alone = logistic(points.map(FEATURES.context), ys)
  const both = logistic(points.map(FEATURES['context + prompt no.']), ys)
  const ratio = (fit, i, scale = 1) => `x${Math.exp(fit.w[i] * scale).toFixed(2)} (z ${(fit.w[i] / fit.errors[i]).toFixed(1)})`
  return [ys.reduce((a, b) => a + b, 0), ratio(alone, 1), ratio(both, 1), ratio(both, 2, Math.log(2)), both]
}

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function heldOut(sessions, sign) {
  const next = random(1)
  const models = {
    'one rate for all': train => () => mean(train.map(sign)),
    'bands of 25k': train => {
      const overall = mean(train.map(sign))
      return point => {
        const band = train.filter(p => Math.floor(p.context / 25e3) === Math.floor(point.context / 25e3))
        return (band.reduce((sum, p) => sum + sign(p), 0) + 10 * overall) / (band.length + 10)
      }
    },
    ...Object.fromEntries(
      Object.entries(FEATURES).map(([name, features]) => [
        `logistic: ${name}`,
        train => {
          const { w } = logistic(train.map(features), train.map(sign))
          return point => 1 / (1 + Math.exp(-features(point).reduce((sum, v, i) => sum + v * w[i], 0)))
        },
      ]),
    ),
  }
  const loss = Object.fromEntries(Object.keys(models).map(name => [name, 0]))
  let count = 0
  for (let shuffle = 0; shuffle < 10; shuffle++) {
    const fold = sessions.map(() => Math.floor(next() * 5))
    for (let f = 0; f < 5; f++) {
      const train = sessions.filter((_, i) => fold[i] !== f).flat()
      const test = sessions.filter((_, i) => fold[i] === f).flat()
      for (const [name, model] of Object.entries(models)) {
        const predict = model(train)
        for (const point of test) {
          const q = Math.min(1 - 1e-6, Math.max(1e-6, predict(point)))
          loss[name] -= sign(point) ? Math.log(q) : Math.log(1 - q)
        }
      }
      count += test.length
    }
  }
  return Object.entries(loss).map(([name, total]) => [name, total / count])
}

const mean = list => list.reduce((a, b) => a + b, 0) / list.length

function slipSigns() {
  const root = join(home, '.claude', 'projects')
  const files = safeList(root).flatMap(dir => safeList(join(root, dir)).filter(f => f.endsWith('.jsonl')).map(f => join(root, dir, f)))
  const sessions = []
  for (const file of files) {
    if (statSync(file).size === 0) continue
    const prompts = promptsOf(digestOf(file))
    if (prompts.length) sessions.push(prompts)
  }
  const points = sessions.flat()
  console.log(`\n2. SLIP SIGNS (transcripts: ${sessions.length} sessions, ${points.length} prompts)`)
  if (points.length < 120) return console.log('   Too few prompts to say anything.')

  const gaps = points.flatMap(p => p.gaps)
  const share = (low, high) => pct(gaps.filter(g => g >= low && g < high).length / gaps.length)
  console.log(`   Repeat reads: ${gaps.length}. The earlier read was within 5k tokens: ${share(0, 5e3)}, 5-25k: ${share(5e3, 25e3)}, 25-50k: ${share(25e3, 50e3)}, 50k+: ${share(50e3, Infinity)}.`)

  const signs = {
    'repeat read': p => (p.gaps.length > 0 ? 1 : 0),
    'repeat read >25k back': p => (p.gaps.some(g => g > 25e3) ? 1 : 0),
    'repeat read >50k back': p => (p.gaps.some(g => g > 50e3) ? 1 : 0),
    correction: p => (p.correction ? 1 : 0),
    interrupt: p => (p.aborted ? 1 : 0),
    'correction or interrupt': p => (p.correction || p.aborted ? 1 : 0),
    'any sign': p => (p.gaps.length > 0 || p.correction || p.aborted ? 1 : 0),
    'any, repeat reads >25k': p => (p.gaps.some(g => g > 25e3) || p.correction || p.aborted ? 1 : 0),
  }
  console.log('\n   Odds of a sign per 100k more context, alone and with prompt number taken into account; and per doubling of the prompt number.')
  console.log('   |z| under 2 is no clear effect.')
  console.log(`   ${'sign'.padEnd(26)} ${pad('prompts', 7)}   ${pad('context alone', 18)}   ${pad('context, with prompt no.', 24)}   ${pad('prompt no. x2', 16)}`)
  let quality
  for (const [name, sign] of Object.entries(signs)) {
    const [count, alone, withN, perDoubling, fit] = oddsRatios(points, sign)
    if (name === 'correction or interrupt') quality = fit
    console.log(`   ${name.padEnd(26)} ${pad(count, 7)}   ${pad(alone, 18)}   ${pad(withN, 24)}   ${pad(perDoubling, 16)}`)
  }
  // The largest rise in corrections and interrupts from 100k to 500k that the data cannot rule out (95%).
  const upper = Math.exp(4 * (quality.w[1] + 1.96 * quality.errors[1]))
  console.log(`   Corrections and interrupts, 100k to 500k: a rise beyond x${upper.toFixed(2)} is ruled out (95%).`)

  console.log('\n   Share of prompts with any sign, by context (rows) and prompt number (columns)')
  const nBands = [[1, 6], [6, 21], [21, Infinity]]
  console.log(`   ${''.padEnd(10)}${nBands.map(([a, b]) => pad(`n ${a}-${b === Infinity ? '' : b - 1}`, 16)).join('')}`)
  for (const [low, high] of bands([0, 100e3, 200e3, Infinity])) {
    const cells = nBands.map(([a, b]) => {
      const group = points.filter(p => p.context >= low && p.context < high && p.n >= a && p.n < b)
      return pad(group.length ? `${pct(mean(group.map(signs['any sign'])))} of ${group.length}` : '-', 16)
    })
    console.log(`   ${range(low, high).padEnd(10)}${cells.join('')}`)
  }

  console.log('\n   Predicting any sign in sessions held out from the fit (5 folds, 10 shuffles). Lower log loss is better.')
  for (const [name, loss] of heldOut(sessions, signs['any sign'])) console.log(`   ${name.padEnd(30)} ${loss.toFixed(4)}`)

  console.log('\n   Share of prompts past a size')
  for (const size of [150e3, 250e3, 400e3]) console.log(`   ${k(size)}: ${pct(points.filter(p => p.context >= size).length / points.length)}`)
  console.log(`   Sessions reaching 400k: ${sessions.filter(s => s.some(p => p.context >= 400e3)).length} of ${sessions.length}`)
}

function safeList(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function bands(edges) {
  return edges.slice(0, -1).map((low, i) => [low, edges[i + 1]])
}

function range(low, high) {
  return high === Infinity ? `${k(low)}+` : `${k(low)}-${k(high)}`
}

costByContext()
slipSigns()
