import { describe, expect, test } from 'claude-code/testing'

import { digestTranscript, summariseDigest } from '../hooks/digest'
import { DIGEST, DIGEST_TRANSCRIPT } from './fixtures/digest'

describe('digestTranscript', () => {
  test('keeps the main conversation\'s responses, file tool calls, turn starts, interrupts and compactions, past the traps', () => {
    expect(digestTranscript(DIGEST_TRANSCRIPT)).toBe(DIGEST)
  })

  test('nothing to keep is an empty digest', () => {
    expect(digestTranscript('{"type":"permission-mode"}\n')).toBe('')
  })
})

describe('summariseDigest', () => {
  test('sums up each turn as a log row would: context, requests, gap and slip signs', () => {
    expect(summariseDigest(DIGEST, 7, [])).toEqual({
      mtimeMs: 7,
      // The first request's context: what was loaded before the first prompt, and the prompt.
      preloaded: 20_005,
      prompts: [
        // Read again unchanged: one repeat. Another part of the file is no repeat.
        { n: 1, context: 24_005, requests: 3, slip: 1 },
        // A message from another session starts a turn; its text is not judged.
        { n: 2, context: 24_505, idleMs: 1_788_000, requests: 1, slip: 0 },
        // A correction, a part read again, and an interrupt.
        { n: 3, context: 24_705, idleMs: 1_796_000, requests: 1, slip: 3 },
        // After a compaction a read is no repeat. The /model line had no response: no turn.
        { n: 4, context: 10_005, idleMs: 1_197_000, requests: 1, slip: 0 },
      ],
    })
  })

  test('a first prompt that pastes in a saved handoff is noted', () => {
    expect(summariseDigest(DIGEST, 7, ['Pick up the handoff: "timestamp":"x" and a\ttab']).fromHandoff).toBe(true)
  })
})
