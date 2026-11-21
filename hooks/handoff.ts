// The handoff prompt: the first message of a new chat, written by the model
// from this conversation so the new chat can carry on without it. Pure: no `$`.

/**
 * What the model is asked, after the whole conversation. It names no
 * effort and changes nothing ahead of it, so the cached conversation is
 * read as it stands.
 */
export const HANDOFF_PROMPT =
  'This is an automatic request from the token-usage-anatomy tool, not a new task from the user. ' +
  'The user is about to continue this work in a new chat that starts with none of this conversation. ' +
  'Write the first message for that new chat: a self-contained handoff prompt, in the user\'s voice, ' +
  'that gives a fresh assistant everything it needs to carry on. Include: the goal and why it matters; ' +
  'the current state (what is done and verified, what is not); the decisions made and their reasons, ' +
  'including approaches tried and rejected; the exact files, paths, commands, names and values that matter; ' +
  'what to do next, in order; and any open questions and standing preferences the user has stated. ' +
  'Leave out the history of how we got here, tool output, and anything the new assistant can read again ' +
  'from the files itself. Be specific and compact: 600 words at most. You have no tools here. ' +
  'Reply with the handoff prompt only, with no preamble and no closing remarks.'

/** Where a session's handoff prompt is saved: one file, replaced each time. */
export const handoffPath = (logDir: string, sessionId: string): string => `${logDir}/handoffs/${sessionId}.md`

/** A prompt's size in tokens, estimated at four characters a token. */
export const textTokens = (text: string): number => Math.round(text.length / 4)

/** Why a handoff request brought no text, in words for the person. */
export function failureText(reason: string, status?: number | null): string {
  if (reason === 'nothing-to-fork') {
    return 'there is no conversation to hand off yet'
  }

  if (reason === 'api-error') {
    return `the request failed${status === null || status === undefined ? '' : ` (HTTP ${status})`}`
  }

  if (reason === 'empty-reply') {
    return 'the model replied with no text'
  }

  return 'the request was cut short'
}
