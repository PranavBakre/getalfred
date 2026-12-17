// An answer that never left the terminal (17 Dec 2026, ported from the owner's own assistant: claude-whatsapp 5911063
// and fbdac30's rework).
//
// What happened there: one of his questions tripped a model's safeguards, Claude Code moved the whole session to an older
// model, and on it the session wrote its WhatsApp answers as plain text in its own terminal instead of calling reply.
// Five of his messages in a row got the quick talker's "On it." and a reaction, and nothing else. His words: "why is it
// that you say on it and don't respond on WhatsApp. this is broken", then "He does not respond, he only reacts". The
// rule "he sees only what goes through the reply tool" was already in the session's instructions; only a check on the
// outcome, in the plumbing, catches a model that changed under it. (src/lib/fallback.ts has the other half: the watchdog
// starts a fresh session once it is idle.)
//
// The rule, checked by the bridge every few seconds once the session's turn has ended (seen idle for a settle time) and
// nothing of the person's is still held, for each of their messages since the guard was switched on, oldest first, each
// judged by its OWN turn in the live session's chat file (a burst that reached the session as one prompt is one turn):
//   - an answer reached them during that turn (the bridge recorded a session reply between the prompt and the turn's
//     end), or the turn called a tool whose outcome the bridge tells them itself (reply, send_check, email_check,
//     set_feature, change_rule ... ANSWER_TOOLS) and it did not fail: nothing to do;
//   - such a call failed: one note to the session to send it again;
//   - the bridge asked them something of its own during that turn (a "say yes" question, an email check, a Vault offer):
//     that question is the turn's answer; one asked later (a send check for their next message) stays the last thing
//     they see: nothing goes on top of it until it is answered, then this message's turn is judged;
//   - the turn ended with words for them and no send: those words go to them, quoting their message, through the same
//     road as the reply tool, and the session is told with their next message;
//   - a reaction is never an answer ("he only reacts"): a ✅ next to words for them sends the words, a ✅ with nothing for
//     them on a question gets the nudge below; only a ✅ to a plain "thanks" / "ok" stays a ✅;
//   - it said "No reply needed", or it started a job (the board reports it): nothing; it ended on an API error (a usage
//     limit: the watchdog's restart hands it over): it waits, and an error line is never sent;
//   - its words were a note to the terminal (about them in the third person, a report of what was done, a tool dump,
//     an error, anything key-like) or there were none: one note to the session (never to them), then one more look at
//     the nudged turn; words for them then go, anything else ends it;
//   - so each message gets at most one send and one nudge; messages from before the guard started, or older than 6
//     hours, are left alone.
// The no-answer rule (src/lib/no-answer.ts) stays behind it for what this can't see: a turn still running after 10
// minutes, a chat file it can't read.

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { lastSessionChat } from './claude-blocked.ts'
import { TOO_OLD_MS, mins, nudgeNote as noAnswerNote } from './no-answer.ts'

export { TOO_OLD_MS }
export const SETTLE_MS = 10_000
export const MIN_AGE_MS = 15_000
/** how much of the live chat file is read (its end); more when a message's prompt is further back (photos read in a turn) */
export const TAIL_BYTES = 3 * 1024 * 1024
export const BIG_TAIL_BYTES = 24 * 1024 * 1024
/** a session reply recorded this long after the turn's last row still belongs to it */
export const REPLY_SLACK_MS = 10_000
/** at most this many of their messages are looked at in one tick (the newest) */
export const MAX_TODO = 30

// Alfred's channel is the MCP server "whatsapp": its tools reach the session as mcp__whatsapp__<name>. Another server's
// tool with the same short name (a Slack "reply") never counts.
const ours = (names: string) => new RegExp(`^(?:mcp__whatsapp__)?(?:${names})$`)
/**
 * Tools that answer them: put something in their own chat, or have the bridge tell them the outcome itself (each
 * description says "the bridge tells him ... do not repeat it", or shows them a check to say yes to).
 */
const ANSWER_TOOLS = ours('reply|send_check|send_check_again|tidy_chats|set_feature|change_rule|browser_sign_in|email_check|connect_service|action_check|laptop_asks|phone_alert|talk_for_me_control|addon_ready')
/** a reaction to their message: an answer to "thanks", not to a question */
const REACT_TOOLS = ours('react')
/** a job put on the board: its progress lines and its end report answer them */
const JOB_TOOLS = ours('job_start')

export type TurnRead = {
  /** the chat file has the message (the session got it) */
  found: boolean
  /** an answering tool call that did not fail */
  answered: boolean
  /** answering tool calls, all of which failed */
  failed: boolean
  /** the turn reacted to their message */
  reacted: boolean
  /** the turn started a job on the board */
  startedJob: boolean
  /** the turn's last answer row is an API error (a usage limit, an overloaded server) */
  errored: boolean
  /** the turn's last words written in the terminal, if any (error and synthetic rows are never words) */
  finalText: string | null
  /** the prompt's own id in the chat file (one prompt can carry a burst of their messages), and its words */
  promptId: string | null
  promptText: string | null
  /** wall-clock ms of the prompt and of the turn's last row */
  startedAt: number | null
  endedAt: number | null
  /** wall-clock ms of the prompt that ended the turn (null = none yet): a send after it belongs to the next turn */
  nextAt: number | null
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b: any) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n')
}

/** A new prompt for the session: one of its channel messages (theirs, a task, a bridge note) or another session's note. */
const isPrompt = (r: any): boolean => {
  if (r?.type !== 'user') return false
  const t = textOf(r.message?.content)
  return t.includes('<channel ') || t.includes('<cross-session-message')
}

/** A tool result that says the call did not go through (Alfred's channel answers `error: ...` with isError). */
const resultFailed = (b: any): boolean => {
  if (b?.is_error === true) return true
  const t = typeof b?.content === 'string' ? b.content : Array.isArray(b?.content) ? b.content.map((c: any) => c?.text ?? '').join(' ') : ''
  return /^\s*(error\b|MCP error|HTTP \d{3})/i.test(t)
}

/** what marks their message in a prompt (the channel's tag) */
export const messageMark = (id: string) => `message_id="${id}"`
/** what marks it in the watchdog's hand-over after a restart (src/channel.ts renderRecovered) */
export const handoverMark = (id: string) => `(message_id ${id})`
/** what marks the bridge's nudge about their message in a prompt */
export const nudgeMark = (id: string) => `[no answer reached him: ${id}]`

/** The chat file's lines as rows (a cut first line, the start of a tail, is skipped). Parsed once per look. */
export function parseRows(jsonl: string): any[] {
  const rows: any[] = []
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue
    try { rows.push(JSON.parse(line)) } catch { /* a cut line at the start of a tail */ }
  }
  return rows
}

/** Claude Code's own row when a turn is cut short (Escape: a steer, the hold cap, "stop"), or the bridge's note saying so. */
const CUT_SHORT = /\[Request interrupted|so your turn was interrupted|The turn you were in has been interrupted/

/**
 * The turn that answered a prompt carrying one of these marks, read from the session's chat rows. The last such
 * prompt wins (a hand-over after a restart, a nudge); the turn runs until the next prompt. A turn cut short goes on
 * into the next one (that turn answers both). Its last words are the text after its last tool call (a "Let me check
 * the calendar." before a command is not an answer); a reaction after the words leaves them standing.
 */
export function readTurn(rows: any[], marks: string[]): TurnRead {
  const want = marks.filter(Boolean)
  const none: TurnRead = { found: false, answered: false, failed: false, reacted: false, startedJob: false, errored: false, finalText: null, promptId: null, promptText: null, startedAt: null, endedAt: null, nextAt: null }
  if (!want.length || !rows.length) return none
  let start = -1
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    if (r?.type === 'user' && want.some(w => textOf(r.message?.content).includes(w))) { start = i; break }
  }
  if (start < 0) return none
  const at = (r: any) => { const t = Date.parse(r?.timestamp ?? ''); return Number.isFinite(t) ? t : null }
  const out: TurnRead = { ...none, found: true, promptId: rows[start].uuid ?? null, promptText: textOf(rows[start].message?.content), startedAt: at(rows[start]), endedAt: at(rows[start]) }
  const calls = new Map<string, boolean>() // answering tool call id -> did it fail?
  let cut = false
  for (let i = start + 1; i < rows.length; i++) {
    const r = rows[i]
    if (isPrompt(r)) {
      if (!cut && !CUT_SHORT.test(textOf(r.message?.content))) { out.nextAt = at(r); break }
      cut = false
      out.finalText = null // the cut-short turn's words were not its answer; the next turn's are
      continue
    }
    const t = at(r)
    if (t != null && (r?.type === 'assistant' || r?.type === 'user')) out.endedAt = t
    const content = Array.isArray(r?.message?.content) ? r.message.content : []
    if (r?.type === 'user') {
      if (CUT_SHORT.test(textOf(r.message?.content))) cut = true
      for (const b of content) if (b?.type === 'tool_result' && calls.has(String(b.tool_use_id))) calls.set(String(b.tool_use_id), resultFailed(b))
      continue
    }
    if (r?.type !== 'assistant' || r.isSidechain) continue
    const synthetic = !!r.isApiErrorMessage || r.message?.model === '<synthetic>'
    out.errored = synthetic
    if (synthetic) continue
    for (const b of content) {
      const name = String(b?.name ?? '')
      if (b?.type === 'tool_use' && ANSWER_TOOLS.test(name)) calls.set(String(b.id), false)
      if (b?.type === 'tool_use' && REACT_TOOLS.test(name)) out.reacted = true
      if (b?.type === 'tool_use' && JOB_TOOLS.test(name)) out.startedJob = true
      if (b?.type === 'tool_use' && !REACT_TOOLS.test(name)) out.finalText = null // words before a command: a preamble
      if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.finalText = b.text.trim()
    }
  }
  const all = [...calls.values()]
  out.answered = all.some(failed => !failed)
  out.failed = all.length > 0 && all.every(failed => failed)
  return out
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** words written to them: "you", "your" ... */
const TO_THEM = /\b(you|your|yours|you're|youre|you've|you'll|you'd|u)\b/i
/** an error line, should one ever come through as words */
const ERROR_LINE = /^(API Error|error\b|You've hit your|You have hit your|You've reached your|Claude AI usage limit|Request timed out|Prompt is too long|Credit balance is too low|Invalid API key|Please run \/login|OAuth token has expired|Overloaded|Rate limit(ed)?\b|\d{3} \{)|\bAPI Error\b|"type"\s*:\s*"error"|\bHTTP \d{3}\b|\bE(CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|PIPE|ACCES|NOENT)\b|\bMCP error\b|\b(couldn't|could not|failed to) (send|reply|reach)\b/im
/** the plumbing: the channel's tags, tool names, WhatsApp ids, a stack trace, a shell line, a code block */
const TOOL_DUMP = /<\/?channel\b|<cross-session-message|\[bridge[\]:]|\bmcp__\w+|\btool_(use|result)\b|@(s\.whatsapp\.net|lid|g\.us)\b|Traceback \(most recent call last\)|^\s+at \S+ \(\S+:\d+:\d+\)|^\$ \S|```/m
/** never pass on something that looks like a key or a login */
const KEY = /(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[abp]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)/
/** a report of what was done ("Answered his question.", "Sent the check.") */
const REPORT = /^(answered|told|replied|sent|relayed|passed|handed|noted|logged|saved|reacted|acknowledged|forwarded|skipped|ignored|done[.:!])\b/i
/** them in the third person: the session calls its owner "he" (the channel's own instructions) or "the user" */
const ABOUT_THEM = /^he\b|\b(the user|the owner)\b|\bhis (message|question|ask|request|chat|reply|voice note|words)\b|\b(told|answered|replied to|reacted to|thanked|messaged|pinged|nudged|asked) him\b|\bhe (asked|said|says|wants|wanted|sent|meant|means|mentioned|replied|confirmed)\b/i
/** the session deciding no answer is needed (also right after the bridge's nudge, which says "do nothing" then) */
const NO_ANSWER = /^\(?\s*(no (reply|answer|response|action|message)( is| was)? (needed|required|necessary)|nothing (more )?(to (send|say|reply|answer|add|do)|needed|required)|no need to (reply|answer|respond|send)|not replying|no further (action|reply|response))\b/i

/**
 * What the turn's last words are: an answer for them, a deliberate "no answer", or a note to the terminal. `names` = the
 * person's own name(s) from WhatsApp: words that name them without a "you" are about them, not to them.
 */
export function judgeWords(text: string | null, names: string[] = []): 'send' | 'silent' | 'nudge' {
  const t = String(text ?? '').trim()
  if (!t) return 'nudge'
  if (NO_ANSWER.test(t)) return 'silent'
  if (ERROR_LINE.test(t) || TOOL_DUMP.test(t) || KEY.test(t) || REPORT.test(t)) return 'nudge'
  if (/^[[{]/.test(t)) { try { JSON.parse(t); return 'nudge' } catch { /* words that start with a bracket */ } }
  if (/\b(the user|the owner)\b/i.test(t)) return 'nudge'
  if (!TO_THEM.test(t)) {
    if (ABOUT_THEM.test(t)) return 'nudge'
    // as written (capitalised): a "Will" or "May" is not the word "will" or "may"
    if (names.some(n => n.length > 1 && new RegExp(`(^|[^\\p{L}])${esc(n)}([^\\p{L}]|$)`, 'u').test(t))) return 'nudge'
  }
  return 'send'
}

export type LostTarget = { id: string; at: number; text: string }

export type LostInput = {
  now: number
  /** one message of theirs (the oldest one not dealt with) */
  target: LostTarget | null
  /** what was already done per message id: 'nudged' still gets one more look, anything else is finished */
  handled: Map<string, string>
  /** the session mid-turn? true / false / null = can't tell */
  turn: boolean | null
  /** how long the session has been seen idle without a break (ms) */
  idleForMs: number
  /** messages of theirs still held, not yet handed to the session */
  heldWaiting: boolean
  /** a job on the board started after their message and still open (a helper is on it) */
  jobAfter: boolean
  /** the turn read for this message (null = not read / no chat file) */
  read: TurnRead | null
  /** the bridge recorded a session reply to them during that turn */
  reachedDuringTurn?: boolean
  /**
   * A question or check of the bridge's own (a "say yes" question, an email or send check) is the last thing they got
   * and went after their message: 'own' = it went during this message's turn (it is that turn's answer); 'open' = it
   * came later (another message's turn): nothing goes on top of it until it is answered.
   */
  asked?: 'own' | 'open' | null
  /** the person's own name(s) (see judgeWords) */
  names?: string[]
  /** overrides for tests: how old their message must be, how long the session must have been idle */
  minAgeMs?: number
  settleMs?: number
}

export type LostAction =
  | { do: 'wait'; why: string }
  | { do: 'send'; text: string }
  | { do: 'nudge'; why: string }
  | { do: 'silent'; why: string }

/** Is it time to look at the chat file at all? (the cheap checks; `read` is not needed for them) */
export function readyToRead(inp: Omit<LostInput, 'read'>): { ok: true } | { ok: false; why: string } {
  const { target, now } = inp
  if (!target || !target.id) return { ok: false, why: 'nothing unanswered' }
  const was = inp.handled.get(target.id)
  if (was != null && was !== 'nudged') return { ok: false, why: 'already dealt with' }
  const age = now - target.at
  if (age < (inp.minAgeMs ?? MIN_AGE_MS)) return { ok: false, why: 'too new' }
  if (age > TOO_OLD_MS) return { ok: false, why: 'too old' }
  if (inp.turn !== false) return { ok: false, why: inp.turn ? 'turn running' : 'turn unknown' }
  if (inp.idleForMs < (inp.settleMs ?? SETTLE_MS)) return { ok: false, why: 'just went idle' }
  if (inp.heldWaiting) return { ok: false, why: 'messages still held' }
  if (inp.jobAfter) return { ok: false, why: 'a job is on it' }
  return { ok: true }
}

/**
 * `read` is the turn after their message, or (once nudged) the turn after the nudge. After a nudge there is no second
 * nudge: words for them are sent, anything else ends it ('silent').
 */
export function decideLost(inp: LostInput): LostAction {
  const ready = readyToRead(inp)
  if (!ready.ok) return { do: 'wait', why: ready.why }
  const nudged = inp.handled.get(inp.target!.id) === 'nudged'
  const r = inp.read
  if (!r || !r.found) return { do: 'wait', why: nudged ? 'the session has not taken the nudge yet' : 'the session has not got it yet' }
  if (inp.reachedDuringTurn || r.answered) return { do: 'silent', why: 'an answer reached them' }
  if (r.startedJob) return { do: 'silent', why: 'a job reports it' }
  if (r.errored) return { do: 'wait', why: 'the turn ended on an API error' }
  if (inp.asked === 'own') return { do: 'silent', why: 'the bridge asked them something in that turn' }
  if (inp.asked === 'open') return { do: 'wait', why: 'a bridge question waits for their answer' }
  if (r.failed) return nudged ? { do: 'silent', why: 'its send failed again' } : { do: 'nudge', why: 'its send failed' }
  const v = judgeWords(r.finalText, inp.names)
  if (v === 'send') return { do: 'send', text: r.finalText! }
  if (v === 'silent') return { do: 'silent', why: 'no answer needed' }
  if (nudged) return { do: 'silent', why: 'nothing for them after the nudge' }
  if (r.reacted && plainAck(inp.target!.text)) return { do: 'silent', why: 'it reacted to a thanks' }
  return { do: 'nudge', why: r.finalText ? 'words were a note to the terminal' : 'no words for them' }
}

const said = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Their message is only a thanks / ok / an emoji: a reaction answers it. */
export function plainAck(text: string): boolean {
  const t = said(text).toLowerCase().replace(/[.!,]+/g, ' ').trim()
  if (!t) return false
  if (/^[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\s]+$/u.test(t)) return true
  return /^(ok(ay)?|k|kk|cool|great|nice|perfect|awesome|super|amazing|thanks?( a lot| so much| man| bro| buddy)?|thank you( so much)?|thx|ty|tysm|got it|noted|sure|fine|done|alright|all good|sounds good|haha+|lol|yay|wow)( (thanks?|thank you|man|bro))?$/.test(t)
}

/** The note to the session when its answer stayed in the terminal (or failed): the no-answer note, marked so its turn can be found. */
export function nudgeNote(target: LostTarget, now: number): string {
  return `${nudgeMark(target.id)} Your turn on it ended without an answer reaching him. ${noAnswerNote(now - target.at, target.text)}`
}

/** The note the session gets with their next message after the bridge sent its terminal words for it. */
export function sentNote(target: LostTarget, text: string, now: number, confirmed = true): string {
  return `your answer to his message "${said(target.text).slice(0, 120)}" (${mins(Math.max(0, now - target.at))} ago) was written in the terminal, not sent; the bridge sent those words to him on WhatsApp for you ("${said(text).slice(0, 120)}"). ${confirmed ? 'He has seen them.' : 'WhatsApp did not confirm it; it may still arrive, so do not send it again.'} Always answer him with reply.`
}

/**
 * The live session's chat file: the chat id scripts/run-session.sh noted at its start (<state>/session-chat.json), so
 * only words this session wrote are ever read; with no id noted, the newest chat file in the folder.
 */
export function liveChatFile(stateDir: string, dir: string): string | null {
  if (!dir || !existsSync(dir)) return null
  const id = lastSessionChat(stateDir)
  if (id) { const p = join(dir, `${id}.jsonl`); return existsSync(p) ? p : null }
  let best: { p: string; m: number } | null = null
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith('.jsonl')) continue
    try { const p = join(dir, e.name); const m = statSync(p).mtimeMs; if (!best || m > best.m) best = { p, m } } catch { /* gone meanwhile */ }
  }
  return best?.p ?? null
}
