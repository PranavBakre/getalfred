// Talk for me (0.3.0; upgraded 17 Dec 2026 to the owner's own talk mode, claude-whatsapp 3d66722, 6235d3a, e06b401,
// 35d0f4a, 3970041). His words when he picked it as a launch: "talk for me for a few minutes". On his own assistant,
// 13 Dec 2026: "can you please talk to [her] continuously for the next one hour? ... you don't need to have me in
// between ... be proactive", then "Fix this, man. It's only my affirmation and any type of words is good."
//
// For a set time (up to 3 hours) the assistant chats by itself with ONE person he named, in his voice, on the topic
// he gave: it can open the talk, write a few lines in a row, react, send pictures it found, see their photos and hear
// their voice notes. What makes it safe is that the bridge, not the model, holds every rule:
//   - only HE starts, moves or ends it: his own words in his own chat ("talk for me with Sam for 1 hour about the
//     trip"), or any wording of his through talk_for_me_control, which must cite his own fresh message in his own
//     chat (handed to the session, under 15 minutes old, not forwarded, used once) that names the person;
//   - the name must match exactly one one-to-one chat, or nothing starts and he is asked; a group is refused; one
//     window at a time;
//   - while it is on, only that person's one-to-one messages reach the session, and only ones written during it;
//   - a line goes only to that person, only while it is on: one opening message in its first OPEN_MS, after that only
//     once they have written, at most MAX_IN_A_ROW in a row, PER_MINUTE a minute and MAX_SENDS a window; reactions only
//     to a message they wrote in this window; pictures only from the talk pictures folder, really pictures;
//   - his rule "Careful when talking for you" (on unless he switched it off) refuses codes, numbers, money, email
//     addresses and promises in what goes;
//   - what was said is shown to him every DIGEST_MS and at the end (never on top of a send check he may be answering);
//     "stop" or "end talk for me" ends it at once, and so does his own message to them (he has taken over).

import type { DatabaseSync } from 'node:sqlite'
import { constants as fsConstants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename, dirname, extname, resolve } from 'node:path'
import { normalize } from './approval.ts'

/** a start with no time given (only for an exact saved name): an hour, like the owner's talk mode */
export const DEFAULT_MINUTES = 60
export const MAX_MINUTES = 180
/** lines from the assistant in one window */
export const MAX_SENDS = 40
export const PER_MINUTE = 6
/** lines from the assistant since they last wrote */
export const MAX_IN_A_ROW = 4
/** the one opening line may go only this soon after he starts it */
export const OPEN_MS = 10 * 60_000
/** what was said is shown to him this often (and at the end) */
export const DIGEST_MS = 10 * 60_000
/** one line is at most this long: a chat message, not a letter */
export const MAX_REPLY_CHARS = 1500
/** talk_for_me_control: the message of his it cites must have reached the bridge (and been written) this recently */
export const GROUND_MS = 15 * 60_000
/** reactions in one window, on any one message of theirs (a second one replaces the first), and a minute */
export const MAX_REACTS = 30
export const REACTS_PER_MESSAGE = 2
export const REACTS_PER_MINUTE = 6
/** pictures: per line, per window, and how big one may be */
export const IMAGES_PER_MESSAGE = 3
export const MAX_IMAGES = 12
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024
/** the session's own folder for pictures it found for a talk (the only place a picture in a talk can come from) */
export const TALK_MEDIA = 'talk-media'

export type TalkWindow = {
  id: number; chatRef: string; jid: string; user: string; name: string
  startedAt: number; endsAt: number; endedAt: number | null; endReason: string | null; endTold: boolean
  sends: number; maxSends: number; owedSince: number | null; lastInAt: number | null
  /** what he said the talk is about */
  topic: string | null
}

export type TalkCommand =
  /** defaulted = he gave no time: then only an exact saved name starts it, anything else is ordinary chat */
  | { kind: 'start'; who: string; minutes: number; defaulted: boolean; topic: string | null }
  | { kind: 'extend'; minutes: number }
  | { kind: 'end' }
  | { kind: 'status' }

export class TalkError extends Error {}

const NUM = String.raw`(\d{1,4}(?:\.\d+)?|half an?|half|an?|one|two|three)`
const UNIT = String.raw`(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)`
const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, half: 0.5, 'half a': 0.5, 'half an': 0.5 }
const toMinutes = (n: string, unit: string) => Math.round((WORDS[n.toLowerCase()] ?? Number(n)) * (/^h/i.test(unit) ? 60 : 1))
// "talk for me" only ("reply for me to the email in 2 hours" is an ask for the session); voice notes hear "talk for mi"
const TFM = String.raw`talk(?:ing)? for (?:me|mi)`

/** His own words in his own chat → a talk-for-me command, or null (then it is ordinary chat for the session). */
export function parseTalkCommand(text: string): TalkCommand | null {
  const original = String(text ?? '')
  if (/\n/.test(original.trim()) || original.length > 400) return null
  // lower case, no apostrophes or marks but commas (they part a name from a topic), spaces squeezed
  const n = original.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}\s,.]/gu, ' ').replace(/(\D)\.|\.(\D|$)/g, '$1 $2')
    .replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim()
    .replace(/[ ,]+(now|please|pls|right now)$/, '').replace(/^(?:(?:hey|ok|okay) )?(?:alfred,? )?(?:please |pls |can you |could you |will you )+/, '').replace(/[ ,]+$/, '')
  if (!n) return null
  if (new RegExp(`^${TFM}(?: status)?$`).test(n) || /^(?:who are you|whos|who is) talking for me$/.test(n)) return { kind: 'status' }
  // ("turn off talk for me" is the settings switch: it ends a window too, and switches the part off)
  if (new RegExp(`^(?:end|stop|cancel|close|kill) ${TFM}(?: (?:with|for) .+)?$`).test(n)
    || new RegExp(`^${TFM} (?:off|end|stop|over|done)$`).test(n)) return { kind: 'end' }
  let m = new RegExp(`^(?:extend|add(?: to)?) (?:the )?${TFM}(?: (?:with|to|for) [\\p{L} ]+?)?(?: by| for| plus)? ${NUM} ?${UNIT}(?: more)?$`, 'u').exec(n)
    ?? new RegExp(`^${TFM} (?:for )?${NUM} ?${UNIT} more$`).exec(n)
  if (m) return { kind: 'extend', minutes: toMinutes(m[1]!, m[2]!) }
  // "talk for me with Sam for 10 min", "talk for me to Omar for an hour about the trip", "talk to Sam for me for 20
  // minutes", "talk for me for 15 min with Priya Shah"
  let rest: string | null = null
  let minutes: number | null = null
  if ((m = new RegExp(`^${TFM} for ${NUM} ?${UNIT},? (?:with|to) (.+)$`).exec(n))) { minutes = toMinutes(m[1]!, m[2]!); rest = m[3]! }
  else if ((m = new RegExp(`^${TFM} (?:with|to) (.+)$`).exec(n))) rest = m[1]!
  else if ((m = /^talk to (.+?) for me(?:(?:,| ) ?(.*))?$/.exec(n))) {
    // "talk to Sam for me" alone, or with a time after it; anything else after "for me" is an ask for the session
    // ("can you talk to the bank for me about my card")
    if (m[2] && !new RegExp(`^(?:for the next |over the next |for |over |the next |next )?${NUM} ?${UNIT}\\b`).test(m[2])) return null
    rest = `${m[1]!}${m[2] ? ` ${m[2]}` : ''}`
  }
  if (rest == null) return null
  rest = ` ${rest} `
  if (minutes == null) {
    const dur = new RegExp(`[ ,](?:for the next|over the next|for|over|the next|next|plus)? ?${NUM} ?${UNIT}(?=[ ,])`).exec(rest)
    if (dur) { minutes = toMinutes(dur[1]!, dur[2]!); rest = rest.slice(0, dur.index) + ' ' + rest.slice(dur.index + dur[0].length) }
  }
  rest = rest.replace(/\b(?:continuously|nonstop|non stop)\b/g, ' ').replace(/\s+/g, ' ').replace(/^[ ,]+|[ ,]+$/g, '')
  let name = rest
  let topic: string | null = null
  const t = /(?:,|\s+(?=about\b|regarding\b|re\b|on the topic of\b|to help\b|and help\b|help\b|to plan\b|and plan\b))\s*/.exec(rest)
  if (t) {
    name = rest.slice(0, t.index).trim()
    topic = rest.slice(t.index + t[0].length).replace(/^(?:about|regarding|re|on the topic of|to|and)\s+/, '').replace(/^[,\s]+|[,\s.]+$/g, '').slice(0, 200) || null
  }
  name = name.replace(/[,\s.]+$/, '')
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .&()-]{1,59}$/u.test(name) || name.split(' ').length > 6) return null
  const who = normalize(name)
  if (!who || /^(me|him|her|them|you|someone|anyone|everyone|people)$/.test(who)) return null
  // a time spoken as "0 min" or "half a minute": nothing to run
  if (minutes != null && minutes < 1) return null
  return minutes == null
    ? { kind: 'start', who, minutes: DEFAULT_MINUTES, defaulted: true, topic }
    : { kind: 'start', who, minutes, defaulted: false, topic }
}

/**
 * Is this line safe to go under his rule "Careful when talking for you"? Null = yes; otherwise what is wrong with it,
 * in words for the session. A guard on top of the session's rules, not instead of them: it catches the shapes that do
 * harm in one line (a code, an account or phone number, an amount of money, an email address, a promise in his name).
 */
export function replyProblem(text: string): string | null {
  const t = String(text ?? '').trim()
  if (!t) return 'the reply is empty'
  // dates and times are not codes ("2026-11-28", "18:30"); digits with spaces or dashes between them are one number
  // ("98765 43210", "4829-13"); a 4-digit number that is not a year can be a PIN or a short OTP
  const plain = t.replace(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[:.]\d{2}\b/g, ' ')
  const digits = plain.replace(/(\d)[\s-]+(?=\d)/g, '$1')
  if (/\d{5,}/.test(digits)) return 'it has a long number in it (a code, a phone or an account number)'
  if (/\b(?!(?:19|20)\d\d\b)\d{4}\b/.test(plain)) return 'it has a 4-digit number in it (it could be a PIN or a code)'
  if (/\b(otp|one time password|password|passcode|cvv|verification code|pin (?:code|number)|(?:your|my|the) pin)\b/i.test(t)) return 'it is about a code or a password'
  if (/[₹$€£]\s?\d|\d\s?(?:₹|\$|€|£)|\b(?:rs|inr|usd|eur|gbp|rupees?|dollars?|lakhs?|crores?)\b\.?\s?\d|\d\s?(?:k|l)?\s?(?:rs|inr|usd|eur|gbp|rupees?|dollars?|lakhs?|crores?)\b/i.test(t)) return 'it names an amount of money'
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t)) return 'it has an email address in it'
  // wa.me and tel: links carry a number too
  if (/\bwa\.me\/|\b(?:tel|sms|whatsapp):/i.test(t)) return 'it has a phone link in it'
  // a promise to hand something over or to pay, in his name (28 Nov 2026, the live run: asked for his PAN number, the
  // session wrote "will send it a bit later"): the holding line says it will be checked, never that it will happen
  if (/\b(?:i'?ll|i will|will|gonna|going to|i can|can)\s+(?:send|share|transfer|pay|forward|give|book|confirm|lend)\b/i.test(t.replace(/[’]/g, "'"))) return 'it promises to send, share, pay or book something for him'
  return null
}

/**
 * A one-time code, the owner's own talk mode's check (6235d3a: "OTPs only go through an OTP mode he starts"): a code
 * word next to a 4-10 digit number. Part of his rule "Careful when talking for you" here (it catches "the code is 2024",
 * which the number checks let through); switched off, the rule is his (0.10.0: every rule but cold bulk messages is his
 * to change). Null = fine.
 */
export function codeProblem(text: string): string | null {
  const t = String(text ?? '').replace(/https?:\/\/\S+/gi, ' ')
  if (/\b\d{4,10}\b/.test(t) && /\b(otp|one[- ]?time|verification|verify|passcode|password|security code|login code|2fa|code)\b/i.test(t)) return 'it looks like a one-time code or a password, which never goes in talk for me'
  return null
}

/** Words that ask for chatting with someone for him (talk_for_me_control's start must be about this). */
export const TALK_WORDS = /\b(talk|talking|chat|chatting|reply|replying|answer|answering|respond|responding|text|texting|message|messaging|handle|entertain|company)\b/i
/** Words that ask for more time (its extend). */
export const MORE_WORDS = /\b(more|longer|extend|extra|another|keep|continue|till|until|hours?|hrs?|mins?|minutes?)\b/i

/** A reaction: one emoji (skin tones, flags and joined emoji count as one), nothing else. */
export function cleanEmoji(emoji: unknown): string {
  const e = String(emoji ?? '').trim()
  const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(e)]
  if (parts.length !== 1 || e.length > 16 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(e) || /[\p{L}\p{N}]/u.test(e.replace(/[0-9#*]️?⃣/gu, ''))) {
    throw new TalkError('emoji must be one emoji, like 👍 or ❤️')
  }
  return e
}

const IMAGE_KINDS: Record<string, { mimetype: string; magic: (b: Buffer) => boolean }> = {
  '.jpg': { mimetype: 'image/jpeg', magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mimetype: 'image/jpeg', magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.png': { mimetype: 'image/png', magic: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  '.webp': { mimetype: 'image/webp', magic: b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  '.gif': { mimetype: 'image/gif', magic: b => /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1')) },
}

/**
 * A picture the assistant may send in a talk: only a file sitting directly in the talk pictures folder (in the
 * session's own folder, where it saves pictures it found for the talk); a picture from elsewhere on this Mac goes only
 * if the session copied it there (fromHisChats refuses copies from his chats under the careful rule). The path is resolved (links followed) and must still be in that folder; the file is opened without following
 * a link and without waiting on a pipe, must be a plain file with one name (no hard link to a file elsewhere), at most
 * IMAGE_MAX_BYTES, and really a jpg/png/webp/gif (its first bytes, not just its name).
 */
export async function loadTalkImage(dir: string, path: unknown): Promise<{ buf: Buffer; mimetype: string; name: string }> {
  const p = String(path ?? '')
  if (!p) throw new TalkError('a file path is empty')
  let root: string, abs: string
  try { root = await realpath(resolve(dir)) } catch { throw new TalkError(`the talk pictures folder is missing (${dir}): save the picture there first`) }
  try { abs = await realpath(resolve(dir, p)) } catch { throw new TalkError(`file not found: ${basename(p)} (pictures must be saved in ${dir} first)`) }
  if (dirname(abs) !== root) throw new TalkError(`pictures in talk for me can only come from ${dir}; save the picture there first`)
  const kind = IMAGE_KINDS[extname(abs).toLowerCase()]
  if (!kind) throw new TalkError('only pictures (jpg, png, webp, gif) can go in talk for me')
  let fh
  try { fh = await open(abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK) } catch { throw new TalkError(`could not open ${basename(abs)}`) }
  try {
    const st = await fh.stat()
    if (!st.isFile()) throw new TalkError(`${basename(abs)} is not a file`)
    if (st.nlink !== 1) throw new TalkError(`${basename(abs)} is linked to another file; save a fresh copy of the picture`)
    if (st.size > IMAGE_MAX_BYTES) throw new TalkError(`${basename(abs)} is over ${IMAGE_MAX_BYTES / 1024 / 1024} MB; use a smaller picture`)
    if (st.size < 12) throw new TalkError(`${basename(abs)} is not a picture`)
    const buf = Buffer.alloc(Math.min(st.size, IMAGE_MAX_BYTES) + 1)
    let got = 0
    for (let r; got < buf.length && (r = await fh.read(buf, got, buf.length - got, got)).bytesRead > 0;) got += r.bytesRead
    const b = buf.subarray(0, got)
    if (b.length > IMAGE_MAX_BYTES || !kind.magic(b)) throw new TalkError(`${basename(abs)} is not a real ${extname(abs).slice(1)} picture`)
    return { buf: b, mimetype: kind.mimetype, name: basename(abs) }
  } finally { await fh.close() }
}

/**
 * Is this picture a copy of one from his chats (a photo someone sent him, one of his own, a file get_media copied out)?
 * Those are the private pictures the session can read, so under his rule "Careful when talking for you" a byte-for-byte
 * copy of one put in the talk pictures folder is refused (fresh review: the folder rule stops links, not copies). Files
 * of the same size are compared whole; folders that can't be read are skipped. A re-encoded copy is not caught: the
 * session's own rules ("only pictures you found for the topic") are the rest of the guard.
 */
export async function fromHisChats(buf: Buffer, dirs: string[]): Promise<boolean> {
  const { readdir, stat, readFile } = await import('node:fs/promises')
  for (const d of dirs) {
    let names: string[] = []
    try { names = await readdir(d) } catch { continue }
    for (const n of names) {
      const p = resolve(d, n)
      try {
        const st = await stat(p)
        if (st.isFile() && st.size === buf.length && (await readFile(p)).equals(buf)) return true
      } catch { /* gone or unreadable: not a match */ }
    }
  }
  return false
}

/** side 'said' = a line of the assistant's to them; 'react' = its reaction (the text says which, on what); 'him' = his words through the control */
export type TalkLine = { id: number; windowId: number; at: number; side: 'them' | 'said' | 'react' | 'him'; text: string }

export class TalkForMe {
  private db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`CREATE TABLE IF NOT EXISTS talk_for_me (
      id INTEGER PRIMARY KEY AUTOINCREMENT, chat_ref TEXT NOT NULL, jid TEXT NOT NULL, user TEXT NOT NULL, name TEXT NOT NULL,
      started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, ended_at INTEGER, end_reason TEXT, end_told INTEGER NOT NULL DEFAULT 0,
      sends INTEGER NOT NULL DEFAULT 0, max_sends INTEGER NOT NULL, owed_since INTEGER, last_in_at INTEGER)`)
    const cols = (db.prepare('PRAGMA table_info(talk_for_me)').all() as any[]).map(c => c.name)
    if (!cols.includes('topic')) db.exec('ALTER TABLE talk_for_me ADD COLUMN topic TEXT')
    // what was said in each window (theirs, the assistant's lines and reactions, his control words), and whether he was shown it
    db.exec(`CREATE TABLE IF NOT EXISTS talk_for_me_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, window_id INTEGER NOT NULL, at INTEGER NOT NULL, side TEXT NOT NULL, text TEXT NOT NULL,
      msg_id TEXT, remote_jid TEXT, images INTEGER NOT NULL DEFAULT 0, mirrored INTEGER NOT NULL DEFAULT 0)`)
    // his messages the session cited to start, extend or end a window (talk_for_me_control): each one only once
    db.exec('CREATE TABLE IF NOT EXISTS talk_grounds (msg_id TEXT PRIMARY KEY, action TEXT NOT NULL, at INTEGER NOT NULL)')
  }
  private row(r: any): TalkWindow {
    return {
      id: Number(r.id), chatRef: r.chat_ref, jid: r.jid, user: r.user, name: r.name, startedAt: Number(r.started_at), endsAt: Number(r.ends_at),
      endedAt: r.ended_at == null ? null : Number(r.ended_at), endReason: r.end_reason ?? null, endTold: !!r.end_told,
      sends: Number(r.sends), maxSends: Number(r.max_sends), owedSince: r.owed_since == null ? null : Number(r.owed_since),
      lastInAt: r.last_in_at == null ? null : Number(r.last_in_at), topic: r.topic ?? null,
    }
  }
  get(id: number): TalkWindow | null {
    const r = this.db.prepare('SELECT * FROM talk_for_me WHERE id=?').get(id)
    return r ? this.row(r) : null
  }
  /** The window that is on now (not ended, its time not up), if any. There is at most one. */
  live(now = Date.now()): TalkWindow | null {
    const r = this.db.prepare('SELECT * FROM talk_for_me WHERE ended_at IS NULL AND ends_at>? ORDER BY id DESC LIMIT 1').get(now)
    return r ? this.row(r) : null
  }
  /** A new window, or the live one for the same person moved to now + minutes. Another person's live window: refused. */
  start(chat: { ref: string; jid: string; name: string; user: string }, minutes: number, now = Date.now(), topic: string | null = null, maxSends = MAX_SENDS): { w: TalkWindow; moved: boolean } {
    if (!(Number.isFinite(minutes) && minutes >= 1 && minutes <= MAX_MINUTES)) throw new TalkError(`talk for me runs 1 to ${MAX_MINUTES} minutes`)
    const cur = this.live(now)
    if (cur && cur.chatRef !== chat.ref) throw new TalkError(`talk for me is already on with ${cur.name}`)
    if (cur) {
      this.db.prepare('UPDATE talk_for_me SET ends_at=?, topic=COALESCE(?, topic) WHERE id=?').run(now + Math.round(minutes * 60_000), topic, cur.id)
      return { w: this.get(cur.id)!, moved: true }
    }
    const r = this.db.prepare('INSERT INTO talk_for_me(chat_ref,jid,user,name,started_at,ends_at,max_sends,topic) VALUES(?,?,?,?,?,?,?,?)')
      .run(chat.ref, chat.jid, chat.user, chat.name, now, now + Math.round(minutes * 60_000), maxSends, topic)
    return { w: this.get(Number(r.lastInsertRowid))!, moved: false }
  }
  /** More time on the live window, never past MAX_MINUTES from now. */
  extend(id: number, minutes: number, now = Date.now()): TalkWindow {
    const w = this.get(id)
    if (!w || w.endedAt != null || w.endsAt <= now) throw new TalkError('that talk for me has already ended')
    if (!(Number.isFinite(minutes) && minutes >= 1)) throw new TalkError('extend by at least a minute')
    this.db.prepare('UPDATE talk_for_me SET ends_at=? WHERE id=?').run(Math.min(w.endsAt + Math.round(minutes * 60_000), now + MAX_MINUTES * 60_000), id)
    return this.get(id)!
  }
  /** Ended before its time (he said stop, the cap, he wrote to them himself): he is told right away, so marked told. */
  end(id: number, reason: string, now = Date.now()): TalkWindow | null {
    const r = this.db.prepare('UPDATE talk_for_me SET ended_at=?, end_reason=?, end_told=1 WHERE id=? AND ended_at IS NULL AND ends_at>?').run(now, reason, id, now)
    return r.changes ? this.get(id) : null
  }
  /** Windows whose time ran out and he hasn't been told yet; marks them told. */
  takeEnded(now = Date.now()): TalkWindow[] {
    const rows = (this.db.prepare('SELECT * FROM talk_for_me WHERE end_told=0 AND ended_at IS NULL AND ends_at<=?').all(now) as any[]).map(r => this.row(r))
    for (const w of rows) this.db.prepare("UPDATE talk_for_me SET ended_at=ends_at, end_reason='time', end_told=1 WHERE id=?").run(w.id)
    return rows.map(w => this.get(w.id)!)
  }
  /** The live window for a message from any of these ids (phone number or privacy id), if any. */
  forUsers(users: string[], now = Date.now()): TalkWindow | null {
    const w = this.live(now)
    return w && users.filter(Boolean).includes(w.user) ? w : null
  }

  // ---- what was said
  private line(r: any): TalkLine { return { id: Number(r.id), windowId: Number(r.window_id), at: Number(r.at), side: r.side, text: r.text } }
  /** They wrote during the window: kept for the digest and for reactions; something of theirs is now unanswered. */
  heard(windowId: number, text: string, at: number, msgId: string, remoteJid: string): void {
    this.db.prepare('UPDATE talk_for_me SET owed_since=COALESCE(owed_since, ?), last_in_at=? WHERE id=?').run(at, at, windowId)
    this.db.prepare("INSERT INTO talk_for_me_log(window_id,at,side,text,msg_id,remote_jid) VALUES(?,?,'them',?,?,?)").run(windowId, at, text, msgId, remoteJid)
  }
  /**
   * May the assistant send this line now? Checked and counted in one synchronous step (nothing can slip in between),
   * BEFORE it goes: the window is on, an opening line only in its first OPEN_MS and only one, after that only once they
   * have written, at most MAX_IN_A_ROW since they last wrote, PER_MINUTE a minute, the pictures' caps and the window's
   * cap. Returns the log row (dropped again if the send fails).
   */
  claim(w: TalkWindow, text: string, now: number, images = 0): number {
    const cur = this.get(w.id)
    if (!cur || cur.endedAt != null || cur.endsAt <= now) throw new TalkError('talk for me is not on any more (its time ended or he stopped it)')
    const rows = (this.db.prepare("SELECT * FROM talk_for_me_log WHERE window_id=? AND side IN ('them','said') ORDER BY id").all(w.id) as any[]).map(r => this.line(r))
    const them = rows.filter(r => r.side === 'them')
    const mine = rows.filter(r => r.side === 'said')
    // (a window that was on when this version came in: what they wrote before was never logged, but last_in_at knows it)
    if (!them.length && cur.lastInAt == null) {
      if (mine.length) throw new TalkError(`${w.name} hasn't answered your opening line yet; wait for them to write`)
      if (now - cur.startedAt > OPEN_MS) throw new TalkError(`${w.name} hasn't written during this window; an opening line can go only in its first ${OPEN_MS / 60_000} minutes`)
    } else if (mine.filter(r => !them.length || r.id > them.at(-1)!.id).length >= MAX_IN_A_ROW) {
      throw new TalkError(`${MAX_IN_A_ROW} lines in a row already; wait for ${w.name} to write`)
    }
    if (mine.filter(r => r.at > now - 60_000).length >= PER_MINUTE) throw new TalkError(`at most ${PER_MINUTE} lines a minute; wait a little`)
    if (images > IMAGES_PER_MESSAGE) throw new TalkError(`at most ${IMAGES_PER_MESSAGE} pictures in one line`)
    if (images) {
      const sent = Number((this.db.prepare("SELECT COALESCE(SUM(images),0) n FROM talk_for_me_log WHERE window_id=? AND side='said'").get(w.id) as any).n)
      if (sent + images > MAX_IMAGES) throw new TalkError(`at most ${MAX_IMAGES} pictures in one window (${sent} sent so far)`)
    }
    // counted BEFORE it goes: a crash mid-send can never let one more through than the cap
    if (this.db.prepare('UPDATE talk_for_me SET sends=sends+1, owed_since=NULL WHERE id=? AND sends<max_sends').run(w.id).changes !== 1) {
      throw new TalkError(`this window has had its ${cur.maxSends} lines, the most one talk for me allows`)
    }
    return Number(this.db.prepare("INSERT INTO talk_for_me_log(window_id,at,side,text,images) VALUES(?,?,'said',?,?)").run(w.id, now, text, images).lastInsertRowid)
  }
  /**
   * May the assistant react to this message of theirs now? Only a message they wrote in this window; at most
   * REACTS_PER_MESSAGE on one, REACTS_PER_MINUTE a minute and MAX_REACTS a window. Reactions don't use up its lines.
   */
  claimReact(w: TalkWindow, msgId: string, emoji: string, now: number): { lineId: number; key: { remoteJid: string; id: string; fromMe: false } } {
    const target = this.db.prepare("SELECT * FROM talk_for_me_log WHERE window_id=? AND side='them' AND msg_id=? ORDER BY id DESC LIMIT 1").get(w.id, msgId) as any
    if (!target?.remote_jid) throw new TalkError(`that is not a message ${w.name} wrote in this window; use the message_id from their [talk for me] message`)
    const reacts = this.db.prepare("SELECT msg_id, at FROM talk_for_me_log WHERE window_id=? AND side='react'").all(w.id) as any[]
    if (reacts.filter(r => r.msg_id === msgId).length >= REACTS_PER_MESSAGE) throw new TalkError('already reacted to that message; leave it')
    if (reacts.filter(r => Number(r.at) > now - 60_000).length >= REACTS_PER_MINUTE) throw new TalkError(`at most ${REACTS_PER_MINUTE} reactions a minute; wait a little`)
    if (reacts.length >= MAX_REACTS) throw new TalkError(`${MAX_REACTS} reactions already in this window, the most one allows`)
    const on = clip(String(target.text).replace(/\s+/g, ' ').trim(), 60)
    const lineId = Number(this.db.prepare("INSERT INTO talk_for_me_log(window_id,at,side,text,msg_id) VALUES(?,?,'react',?,?)").run(w.id, now, `${emoji} on "${on}"`, msgId).lastInsertRowid)
    return { lineId, key: { remoteJid: String(target.remote_jid), id: msgId, fromMe: false } }
  }
  /** His words that started, moved or ended the window through the control: kept with it, never in the digest. */
  hisWords(windowId: number, text: string, at: number, msgId: string): void {
    this.db.prepare("INSERT INTO talk_for_me_log(window_id,at,side,text,msg_id,mirrored) VALUES(?,?,'him',?,?,1)").run(windowId, at, text, msgId)
  }
  /** The send failed: it was never said (the count stays used). Also for a reaction that failed. */
  unsaid(lineId: number): void { this.db.prepare('DELETE FROM talk_for_me_log WHERE id=?').run(lineId) }
  /** Only part of it went (some pictures): the log keeps what really went. */
  resaid(lineId: number, text: string, images: number): void { this.db.prepare('UPDATE talk_for_me_log SET text=?, images=? WHERE id=?').run(text, images, lineId) }
  /** Windows with lines he has not been shown yet, and when the oldest of them was said. */
  unmirrored(): { windowId: number; oldest: number }[] {
    return (this.db.prepare('SELECT window_id, MIN(at) oldest FROM talk_for_me_log WHERE mirrored=0 GROUP BY window_id').all() as any[])
      .map(r => ({ windowId: Number(r.window_id), oldest: Number(r.oldest) }))
  }
  pendingLines(windowId: number): TalkLine[] {
    return (this.db.prepare('SELECT * FROM talk_for_me_log WHERE window_id=? AND mirrored=0 ORDER BY id').all(windowId) as any[]).map(r => this.line(r))
  }
  /** Shown to him (only once the digest really went). */
  markMirrored(windowId: number, uptoId: number): void {
    this.db.prepare('UPDATE talk_for_me_log SET mirrored=1 WHERE window_id=? AND id<=?').run(windowId, uptoId)
  }

  // ---- his messages that ground a control (each once)
  /**
   * One of HIS own messages in his own chat, as the bridge received it and handed it to the session: held rows of kind
   * 'message' are only ever made from his self chat, and 'released' = handed over (a message his "stop" dropped or the
   * quick talker answered never was). Someone else's talk-for-me message, a timed task or an agent's are other kinds.
   */
  hisMessage(waId: string): { at: number; payload: any } | null {
    const r = this.db.prepare("SELECT payload, at FROM held WHERE wa_id=? AND kind='message' AND state='released'").get(waId) as any
    return r ? { at: Number(r.at), payload: JSON.parse(r.payload) } : null
  }
  groundUsed(waId: string): boolean { return !!this.db.prepare('SELECT 1 FROM talk_grounds WHERE msg_id=?').get(waId) }
  /** False = already used. */
  useGround(waId: string, action: string, at: number): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO talk_grounds(msg_id,action,at) VALUES(?,?,?)').run(waId, action, at).changes === 1
  }
  /** The change it was used for did not happen: his message may be used again. */
  releaseGround(waId: string): void { this.db.prepare('DELETE FROM talk_grounds WHERE msg_id=?').run(waId) }
}

/**
 * A name said in words: a part of the saved name (3+ letters) said as a whole word, or (4+ letters) a word with the same
 * first 4 letters and at most 2 letters more or fewer ("Jonathon" for "Jonathan", a voice note's spelling). Never a
 * longer word that merely starts like it: "alive" is not "Ali", "same" is not "Sam" (fresh review).
 */
export function namedLoosely(name: string, text: string): boolean {
  const words = normalize(text).split(' ').filter(Boolean)
  return normalize(name).split(' ').filter(p => p.length >= 3).some(p => words.some(w => w === p
    || (p.length >= 4 && w.length >= 4 && w.slice(0, 4) === p.slice(0, 4) && Math.abs(w.length - p.length) <= 2)))
}

/** "Talk for me is on with Sam Lee until 10:20, about "the trip" (2 lines sent)" */
export function renderWindow(w: TalkWindow | null, say: (ms: number) => string): string {
  if (!w) return 'Talk for me is off.'
  return `Talk for me is on with ${w.name} until ${say(w.endsAt)}${w.topic ? `, about "${w.topic}"` : ''} (${w.sends} of ${w.maxSends} lines sent${w.lastInAt ? '' : '; they have not written yet'}). Say "stop" to end it.`
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
/** At most n characters, with … when cut. */
export const clipText = clip
/** What was said, for him. Their words can't carry the bridge's own marks into his chat. */
export function renderDigest(w: TalkWindow, lines: TalkLine[], marks: string[]): string {
  const first = w.name.split(' ')[0] || w.name
  const scrub = (t: string) => marks.reduce((acc, m) => acc.split(m).join(''), t).replace(/\s+/g, ' ').trim()
  return [`🗣️ Talk for me with ${w.name}, what was said:`, ...lines.filter(l => l.side !== 'him').map(l => l.side === 'react' ? `Alfred reacted ${clip(scrub(l.text), 100)}` : `${l.side === 'them' ? first : 'Alfred'}: ${clip(scrub(l.text), 300)}`)].join('\n')
}
