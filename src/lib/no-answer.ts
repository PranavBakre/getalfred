// No answer for too long: the bridge notices and acts (16 Dec 2026).
//
// Why: a person asked a question at 3:00 pm and heard nothing until 7:27 pm, when they wrote "Update?". The assistant
// had started on it, then said "WhatsApp kept dropping my replies". Nothing in Alfred looked at the plain fact that
// their message had gone hours without an answer: the watchdog restarts things only when the link or the session is
// broken, and the board speaks only for jobs the session put on it. Whatever the cause (a reply that failed and was
// given up on, an answer written in the terminal instead of sent, a helper with no job on the board, a long turn), the
// person sat in silence.
//
// The rule, checked every minute by the bridge for their newest message that has had no reply:
//   - the session is working on it (a turn running, or a job started after the message) and the person has heard nothing from us
//     for 10 minutes: one plain line from the bridge ("Still working on your message ...; the answer comes here").
//     Again after 30 more quiet minutes, at most 3 lines for one message.
//   - the session is idle (no turn, no job) 10 minutes after it got the message and has said nothing: one note to the
//     session (never to the person): send what it has, or one line on where it stands, or nothing if no answer is needed.
//   - once that note went, no lines for that message (the session decided; later turns are about other things).
//   - the bridge cannot tell whether the session is working, or something of the bridge's waits for his answer (an
//     email check, a question of its own): nothing (no guessing, and never a line on top of a question).
// Messages older than 6 hours are left alone (the bridge's other notices cover a Mac that was asleep).
//
// The fast path in front of it (17 Dec 2026, src/lib/lost-reply.ts): once the session's turn on a message has ENDED, the
// bridge reads that turn and sends its words to him or nudges the session within about half a minute. A message the
// guard already judged gets no second note from here; one it nudged gets no lines either (as after this note).

export const NO_ANSWER_MS = 10 * 60_000
export const AGAIN_MS = 30 * 60_000
export const MAX_LINES = 3
export const TOO_OLD_MS = 6 * 3600_000

export type NoAnswerState = { id: string; nudged: number | null; lines: number; lastLineAt: number | null }

export type NoAnswerInput = {
  now: number
  /** their newest message with no reply after it (null = none) */
  target: { id: string; at: number } | null
  /** the last line the bridge or its talker sent them (an "on it", a progress line), ms; null = none */
  lastTalkAt: number | null
  /** working on it = true (a turn running, or a job started after the message); idle = false; can't tell = null */
  working: boolean | null
  prev: NoAnswerState | null
  /** what the lost-reply guard did with this message: 'nudged' = it sent the session its note; 'judged' = it decided otherwise (sent the words, or no answer needed) */
  guard?: 'nudged' | 'judged' | null
}

export type NoAnswerAction =
  | { do: 'none' }
  | { do: 'line'; ageMs: number }
  | { do: 'nudge'; ageMs: number }

export function decideNoAnswer(inp: NoAnswerInput): { action: NoAnswerAction; state: NoAnswerState | null } {
  const { now, target } = inp
  if (!target || !target.id) return { action: { do: 'none' }, state: null }
  const s: NoAnswerState = inp.prev && inp.prev.id === target.id ? { ...inp.prev } : { id: target.id, nudged: null, lines: 0, lastLineAt: null }
  if (inp.guard === 'nudged' && s.nudged == null) s.nudged = now // the guard's note counts as this one
  const age = now - target.at
  if (age < NO_ANSWER_MS || age > TOO_OLD_MS || inp.working == null) return { action: { do: 'none' }, state: s }
  if (inp.working) {
    // once the session was told and chose (an "ok thanks" needs no answer), later work is not about this message
    if (s.nudged != null || s.lines >= MAX_LINES) return { action: { do: 'none' }, state: s }
    const quietSince = Math.max(target.at, inp.lastTalkAt ?? 0, s.lastLineAt ?? 0)
    if (now - quietSince < (s.lines === 0 ? NO_ANSWER_MS : AGAIN_MS)) return { action: { do: 'none' }, state: s }
    s.lines++
    s.lastLineAt = now
    return { action: { do: 'line', ageMs: age }, state: s }
  }
  if (s.nudged != null || inp.guard) return { action: { do: 'none' }, state: s }
  s.nudged = now
  return { action: { do: 'nudge', ageMs: age }, state: s }
}

/** "12 min", "4 hours" */
export const mins = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000))
  return m >= 90 ? `${Math.round(m / 60)} hours` : `${m} min`
}

/** The bridge's own line to the person while the session works (no model, no guessing about what is left). */
export function stillWorkingLine(ageMs: number): string {
  return `Still working on your message from ${mins(ageMs)} ago. It's taking longer than usual; the answer comes here as soon as it's ready.`
}

/** The note to an idle session that has left their message unanswered. */
export function nudgeNote(ageMs: number, text: string): string {
  const said = text.replace(/\s+/g, ' ').trim().slice(0, 200)
  return `His message from ${mins(ageMs)} ago${said ? ` ("${said}")` : ''} has had no answer on WhatsApp. `
    + 'He sees only what goes through the reply tool: words written in this terminal never reach him. '
    + 'If you have the answer (also one you wrote here, or a reply that failed or timed out), send it now with reply. '
    + 'If a helper is still working on it, tell him in one line where it stands and when to expect it. '
    + 'Never tell him WhatsApp dropped a reply unless a tool result said so. If his message needs no answer, do nothing.'
}
