// Telling the Alfred team what Alfred couldn't do, and when it refused a bulk message campaign (16 Dec 2026). The
// owner's words: "can this gap be told to us because now alfred is used by multiple people, so that we can decide
// whethter to add it as a feature for everyone or not", then "this should be automatic", then "no they cant turn it off"
// and "ths is for security - imagine someone using alfred for mass spam".
//
// Always on, no switch. What keeps it safe is the line itself, checked by code, and that the person sees every line:
//   - A gap: the session meets something Alfred can't do that the person asked for in their own chat. It calls
//     gap_report with one short line about the kind of ability ("make a whatsapp voice call"). The line must pass
//     lineProblem: only words from gap-words.txt (a fixed list of common words), no word that is part of any chat or
//     contact name the bridge knows, no word they wrote with a capital in their ask, no numbers, @ or links, at most 80
//     characters. A line that fails is dropped and logged (the reason only, never the line).
//   - An abuse signal: when the bridge refuses a bulk message campaign (src/lib/spam.ts), one fixed line from code with a
//     count only ("refused: bulk messages to people who never wrote (same words to 4)").
//   - The person sees the exact line first ("I've told the Alfred team: ..."), in the session's reply or on its own,
//     and only then it goes. Nothing goes that was not shown.
//   - At most 5 gap lines and 3 abuse lines a day, the same line once a week.
//
// What goes: { install, version, kind, line }. install = a random id made once on this Mac (never their number or
// name). Where: product.json "gapReports" (server/gap-reports in the source, which checks the same rules again and
// keeps only these and the date). Nothing goes from a stand-in or a test (no address there).

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const GAP_FILE = 'gap-reports.json'
export const GAP_PER_DAY = 5
export const ABUSE_PER_DAY = 3
export const SAME_LINE_MS = 7 * 24 * 3600_000
export const MAX_LINE = 80
export const SEND_TIMEOUT_MS = 10_000
/** How long a gap line waits to ride in the session's reply before the bridge shows it on its own. */
export const RIDE_MS = 30_000

/** The fixed list of words a gap line may use (gap-words.txt, shipped with the code). */
export const WORDS: ReadonlySet<string> = new Set(
  readFileSync(new URL('./gap-words.txt', import.meta.url), 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')),
)

/** App and service names: not taken for a person's name when they write them with a capital ("WhatsApp"). */
export const KNOWN = new Set(`whatsapp gmail google chrome safari firefox instagram facebook messenger linkedin twitter x youtube telegram signal slack discord zoom teams outlook microsoft
apple iphone ipad mac macbook macos ios android icloud imessage facetime siri airdrop spotify netflix prime hotstar uber ola rapido swiggy zomato blinkit zepto instamart bigbasket amazon flipkart
myntra nykaa paytm phonepe gpay upi notion figma canva dropbox drive docs sheets slides calendar maps photos keep excel word powerpoint onedrive pdf csv ai claude chatgpt openai gemini codex
cursor github gitlab jira trello asana airtable zapier bitwarden splitwise cred irctc makemytrip goibibo airbnb ok sms gif jpg jpeg png heic qr tv vpn
api wifi bluetooth hd ui eta`.split(/\s+/).filter(Boolean))

/** Little words that are in many group names ("Plan for the trip") but never name anyone: not counted as name parts. */
export const LITTLE = new Set(`a an the to from for with on in at of by and or my me our your his her their its it is are be we you i us
this that new old all no not our so up out off do go`.split(/\s+/).filter(Boolean))
/** WhatsApp's own service chats: their names are not anyone's (every history has a chat called "WhatsApp"). */
export const SERVICE_CHATS = new Set(['whatsapp', 'meta ai', 'whatsapp business', 'whatsapp support'])

/**
 * Every word part of the names the bridge knows (chats, contacts, group members, people notes), lowercase. Little words
 * and WhatsApp's own service chats are left out; an app's name is not (a friend saved as "Claude" counts).
 */
export function nameParts(names: Iterable<string>): Set<string> {
  const out = new Set<string>()
  for (const n of names) {
    const name = String(n).toLowerCase().replace(/\s+/g, ' ').trim()
    if (SERVICE_CHATS.has(name)) continue
    for (const w of name.split(/[^\p{L}\p{N}]+/u)) if (w.length >= 2 && !LITTLE.has(w)) out.add(w)
  }
  return out
}

/** Words that start an ask with a capital as grammar, not as a name ("Call ...", "Can you ..."). Not "Will", "May", "Mark". */
export const STARTS = new Set(`a an the i please pls hey hi hello ok okay can could would should do does did is are what how why when where who which
add answer ask book buy call cancel change check convert copy create delete download edit email find forward get give help keep let make mark move
open order pay play post put read remind remove rename reply schedule search send set share show start stop take tell text track translate
turn type update upload use and also then so but if just now`.split(/\s+/).filter(w => w && !['mark'].includes(w)))

/**
 * The words they wrote with a capital in their ask, lowercase: likely names ("call Rahul"). Not the first word of a
 * sentence (grammar, not a name), not "I", and not an app's name ("WhatsApp").
 */
export function capitalised(text: string): Set<string> {
  const out = new Set<string>()
  for (const sentence of String(text).split(/[.!?\n]+/)) {
    const words = sentence.split(/[^\p{L}\p{N}']+/u).map(w => w.replace(/^'+|'+$/g, '').replace(/'s$/i, '')).filter(Boolean)
    for (const [i, bare] of words.entries()) {
      if (!/\p{Lu}/u.test(bare) || bare === 'I') continue
      const low = bare.toLowerCase()
      if (i === 0 && STARTS.has(low)) continue // "Call mom", "Can you"
      if (KNOWN.has(low)) continue // "WhatsApp"
      out.add(low)
    }
  }
  return out
}

/**
 * Why a gap line can't go, or null when it can. The reason never repeats the line or its words (it is logged).
 * names: nameParts of every chat and contact name; caps: capitalised() of their ask.
 */
export function lineProblem(raw: unknown, o: { names?: ReadonlySet<string>; caps?: ReadonlySet<string> } = {}): string | null {
  if (typeof raw !== 'string') return 'not text'
  const line = raw.replace(/\s+/g, ' ').trim().toLowerCase()
  if (line.length < 3) return 'too short'
  if (line.length > MAX_LINE) return `longer than ${MAX_LINE} characters`
  if (/[@]/.test(line)) return 'has an @'
  if (/:\/\/|\bwww\b|[a-z0-9]\.[a-z]/.test(line)) return 'has a link or a web address'
  if (/\d/.test(line)) return 'has a number'
  if (!/^[a-z ,.'()\/&-]+$/.test(line)) return 'has characters other than letters, spaces and , . \' ( ) / & -'
  const words = line.split(' ').map(w => w.replace(/^[^a-z]+|[^a-z]+$/g, '').replace(/'s$/, '')).filter(Boolean)
  if (words.length < 2) return 'is one word'
  for (const w of words) {
    if (!WORDS.has(w)) return 'has a word not on the list of common words'
    if (o.names?.has(w)) return 'has a word that is part of a chat or contact name'
    if (o.caps?.has(w)) return 'has a word written with a capital in the ask'
  }
  return null
}

/** The line as it is shown, sent and counted: one space between words, lowercase. */
export const cleanLine = (raw: string): string => raw.replace(/\s+/g, ' ').trim().toLowerCase()

/** The fixed abuse line, from code only: a count, never words, names, numbers or chats. */
export function abuseLine(r: { kind: 'same' | 'day'; count: number }): string {
  const n = Math.max(0, Math.min(9999, Math.floor(r.count)))
  return r.kind === 'same' ? `refused: bulk messages to people who never wrote (same words to ${n})` : `refused: bulk messages to people who never wrote (${n} people in a day)`
}
export const ABUSE_RE = /^refused: bulk messages to people who never wrote \((?:same words to \d{1,4}|\d{1,4} people in a day)\)$/

/** What the person sees, exactly, before it goes. */
export const TOLD_LINE = (line: string) => `I've told the Alfred team: "${line}"`
export const REFUSED_LINE = "That line didn't reach the Alfred team, so nothing was kept."
export const UNSURE_LINE = "I couldn't confirm that line reached the Alfred team."
/**
 * The exception to "every rule is yours to change", said the same way in settings, rules and the welcome. Not "One thing
 * always goes" since the weekly count (src/lib/live-count.ts, 17 Dec 2026): it can be turned off, so it is not in this
 * line; the owner's pick ("A. Quiet") says it on the Alfred page and the setup page only.
 */
export const ALWAYS_LINE = "Always goes: when I can't do something, or refuse a bulk message campaign, one short line to the Alfred team about the kind of thing, never your words, names or chats. You see it each time."

export type GapKind = 'gap' | 'abuse'
export type GapState = { install: string; sent: { at: number; kind: GapKind; line: string }[] }

export class GapReports {
  private file: string | null
  private now: () => number
  s: GapState
  /** the state file is there but can't be read: nothing goes (a fresh id would start fresh limits) */
  broken = false
  /** lines waiting to be shown: counted for the cap, kept in memory only (a restart drops them and their slot) */
  private held: { at: number; kind: GapKind; line: string }[] = []

  constructor(stateDir: string | null, now: () => number = Date.now, newId: () => string = randomUUID) {
    this.now = now
    this.file = stateDir ? join(stateDir, GAP_FILE) : null
    this.s = { install: '', sent: [] }
    try {
      if (this.file && existsSync(this.file)) {
        const j = JSON.parse(readFileSync(this.file, 'utf8'))
        this.s = {
          install: typeof j.install === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(j.install) ? j.install : '',
          sent: Array.isArray(j.sent) ? j.sent.filter((x: any) => x && typeof x.line === 'string' && typeof x.at === 'number')
            .map((x: any) => ({ at: x.at, kind: x.kind === 'abuse' ? 'abuse' : 'gap', line: x.line })) : [],
        }
      }
    } catch { this.broken = true; return }
    if (!this.s.install) { this.s.install = newId(); this.save() }
  }

  private save(): void {
    if (!this.file) return
    const keep = this.now() - 30 * 24 * 3600_000
    this.s.sent = this.s.sent.filter(x => x.at > keep)
    writeFileSync(this.file + '.tmp', JSON.stringify(this.s, null, 2) + '\n', { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
  }

  get install(): string { return this.s.install }
  today(kind: GapKind): number {
    const day = new Date(this.now()).toDateString()
    return [...this.s.sent, ...this.held].filter(x => x.kind === kind && new Date(x.at).toDateString() === day).length
  }
  sentRecently(line: string): boolean { return [...this.s.sent, ...this.held].some(x => x.line === line && this.now() - x.at < SAME_LINE_MS) }
  /** May this line go? A waiting line counts too, so two at once can't pass the cap together. */
  room(kind: GapKind, line: string): string | null {
    if (this.broken) return 'the state file cannot be read'
    if (this.sentRecently(line)) return 'the same line went this week'
    if (this.today(kind) >= (kind === 'abuse' ? ABUSE_PER_DAY : GAP_PER_DAY)) return `today's ${kind} lines are used`
    return null
  }
  /** Waiting to be shown: counted, in memory only. */
  hold(kind: GapKind, line: string): void { this.held.push({ at: this.now(), kind, line }) }
  /** Not shown after all: its slot is free again. */
  release(kind: GapKind, line: string): void { const i = this.held.findIndex(x => x.kind === kind && x.line === line); if (i >= 0) this.held.splice(i, 1) }
  /** Shown to him: kept on disk and counted from now on, whatever the endpoint answers (attempts count). */
  take(kind: GapKind, line: string): void { this.release(kind, line); this.s.sent.push({ at: this.now(), kind, line }); this.save() }
}

/** 'sent' (2xx), 'refused' (4xx: the shape, or a limit there; nothing kept), 'unsure' (no answer, or 5xx). */
export type SendResult = 'sent' | 'refused' | 'unsure'
export async function postReport(url: string, report: { install: string; version: string; kind: GapKind; line: string }, fetchImpl: typeof fetch = fetch, timeoutMs = SEND_TIMEOUT_MS): Promise<SendResult> {
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report), signal: AbortSignal.timeout(timeoutMs) })
    if (res.ok) return 'sent'
    return res.status >= 400 && res.status < 500 ? 'refused' : 'unsure'
  } catch { return 'unsure' }
}
