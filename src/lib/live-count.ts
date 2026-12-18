// Counting how many Alfreds are running (17 Dec 2026). The owner: "do we have an abiluity to atleast track how many
// people have alfred live?", then "yes add it, keep it subtle i dont wnat to spook anyone". Reviewed by GPT-6.3 Astra
// (~/Handbooks/alfred-gap-reports/alive-review/astra-1.md), whose technical fixes are all here; the owner then picked
// option A, "Quiet": nothing on WhatsApp, told on the Alfred page (README) and the setup page (SETUP.md), with
// "stop counting me" to turn it off.
//
// Once per ISO week (UTC, the same week boundaries as the server), and only while WhatsApp is connected, the bridge
// sends exactly { code, version }:
//   code     a random v4 uuid made fresh for that week, never the gap reports' install id (so the weekly count can't be
//            matched up with gap or abuse lines)
//   version  Alfred's version
// Nothing else: no number, name, chats, OS or time zone. It never runs on the start-up path or the reply path (the
// bridge's upkeep timer calls it), one send at a time, a short timeout, failures logged here only. The week is marked
// done only on the server's answer that it kept the code (or already had it, or its weekly cap is full); a missed week
// is never sent later.
// Off: "stop counting me" (his whole message, the bridge, no model); "count me again" undoes it. Kept in
// <state>/weekly-count.json, so it survives updates and restarts, and shown in "settings". Also off: NO_COUNT="1" in
// config.env (kept across updates; setup writes it when it runs with CLAUDE_WA_NO_COUNT=1 or DO_NOT_TRACK=1), which
// the services get as CLAUDE_WA_NO_COUNT=1, or either variable in the bridge's own environment. Never in the stand-in, the tests or the update's
// self-test: the bridge passes no address there (src/bridge.ts main, the same switches as the gap reports).

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const COUNT_FILE = 'weekly-count.json'
/** How long WhatsApp must have been connected before the week's send (never right at start-up). */
export const CONNECTED_FIRST_MS = 10 * 60_000
/** No send in the first or last hour of a week: a Mac clock a little off would put the code in the other week. */
export const EDGE_MS = 3600_000
/** Each Mac picks a random moment in the first two days of a week to send from (so they don't all send in one minute). */
export const SPREAD_MS = 48 * 3600_000
/** At most this many tries a week; after a failure the next try waits an hour per try so far (up to 6). */
export const MAX_TRIES = 8
const SEND_TIMEOUT_MS = 10_000
const DAY = 86_400_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,4}(?:-[0-9a-z.]{1,20})?$/

/** The ISO week of a moment, in UTC: "2026-W51" (the server files a code under the same name). */
export function isoWeek(ms: number): string {
  const d = new Date(ms)
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day) // the week's Thursday decides its year
  const jan1 = Date.UTC(t.getUTCFullYear(), 0, 1)
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - jan1) / DAY + 1) / 7)).padStart(2, '0')}`
}

/** Monday 00:00 UTC of the week holding ms. */
export function weekStart(ms: number): number {
  const d = new Date(ms)
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  return midnight - ((d.getUTCDay() + 6) % 7) * DAY
}

/** His whole message turning the count off or on again (a little politeness and punctuation allowed), else null. */
export function countWords(text: string): 'off' | 'on' | null {
  const t = text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/[.!]+$/, '').replace(/^(please|pls|plz|hey alfred|alfred),? /, '').replace(/,? (please|pls|plz)$/, '').trim()
  if (/^(stop counting me|don't count me|do not count me)( any ?more)?$/.test(t)) return 'off'
  if (/^(count me again|count me in again|count me back in|start counting me again)$/.test(t)) return 'on'
  return null
}

export const COUNT_OFF_TEXT = "Done: I won't send the weekly count, or a note when something breaks here, any more. Say count me again to turn them back on."
export const COUNT_ON_TEXT = "Done: once a week I'll send the Alfred team a random code that changes every week, plus my version, so they can count how many Alfreds are running. And if something breaks here, I'll tell them where it broke, never anything of yours. Say stop counting me to turn it off."
export const COUNT_ENV_OFF_TEXT = 'Counting is switched off on this Mac by a setting, so nothing is sent either way.'
/** "settings": the choice, where he can see it and switch it (like keep-awake). */
export const COUNT_NOTE_ON = 'Once a week I send the Alfred team a random code (new each week) and my version, to count running Alfreds, and where something broke if something breaks here (never anything of yours). Say stop counting me to turn it off.'
export const COUNT_NOTE_OFF = 'Not counted: say count me again to send the weekly count (a random code, new each week, and my version) and where something broke if something breaks here.'
export const COUNT_NOTE_SETTING_OFF = 'Not counted: the weekly count and notes when something breaks are switched off on this Mac by a setting.'

export type CountState = {
  off?: boolean
  /** the week the code below belongs to; a new week makes a new code */
  week?: string
  code?: string
  /** ms; this Mac's random moment this week from which it may send */
  notBefore?: number
  done?: boolean
  tries?: number
  lastTryAt?: number
  /** the last answer, for "cli status"-style looking (never sent anywhere) */
  last?: string
}

export type CountResult = 'stored' | 'duplicate' | 'capped' | 'failed' | 'skipped'

export class LiveCount {
  private file: string
  private url: string | null
  private version: string
  private fetchImpl: typeof fetch
  private now: () => number
  private newId: () => string
  private rand: () => number
  private env: NodeJS.ProcessEnv
  private log: (event: string, data?: Record<string, unknown>) => void
  private timeoutMs: number
  private sending = false
  s: CountState = {}
  /** the file is there but can't be read: nothing goes (his "stop counting me" may be in it) */
  broken = false

  constructor(o: { stateDir: string; url?: string | null; version: string; fetch?: typeof fetch; now?: () => number; newId?: () => string; rand?: () => number; env?: NodeJS.ProcessEnv; log?: (event: string, data?: Record<string, unknown>) => void; timeoutMs?: number }) {
    this.file = join(o.stateDir, COUNT_FILE)
    this.version = o.version
    this.env = o.env ?? process.env
    // never from a test run that did not hand over its own fetch (belt and braces: tests leave the address out anyway)
    this.url = o.url && !(this.env.NODE_TEST_CONTEXT && !o.fetch) ? o.url : null
    this.fetchImpl = o.fetch ?? fetch
    this.now = o.now ?? Date.now
    this.newId = o.newId ?? randomUUID
    this.rand = o.rand ?? Math.random
    this.log = o.log ?? (() => {})
    this.timeoutMs = o.timeoutMs ?? SEND_TIMEOUT_MS
    try {
      if (existsSync(this.file)) {
        const j = JSON.parse(readFileSync(this.file, 'utf8'))
        if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('not an object')
        this.s = {
          ...(j.off === true ? { off: true } : {}),
          ...(typeof j.week === 'string' && typeof j.code === 'string' && UUID.test(j.code) ? { week: j.week, code: j.code, notBefore: Number(j.notBefore) || 0, done: j.done === true, tries: Number(j.tries) || 0, lastTryAt: Number(j.lastTryAt) || 0 } : {}),
          ...(typeof j.last === 'string' ? { last: j.last.slice(0, 40) } : {}),
        }
      }
    } catch { this.broken = true }
  }

  /** A real install with somewhere to send (the bridge left the address out for a stand-in, a test, the self-test). */
  get active(): boolean { return !!this.url }
  /** Switched off in the bridge's environment (an extra off switch). */
  get envOff(): boolean { return this.env.CLAUDE_WA_NO_COUNT === '1' || this.env.DO_NOT_TRACK === '1' }
  /** Counted, as far as his choice and the environment go. */
  counted(): boolean { return !this.s.off && !this.envOff && !this.broken }

  /** His "stop counting me" (false) / "count me again" (true). Returns the line he gets. */
  setCounted(on: boolean): string {
    this.broken = false // his own word now: the file is written fresh
    if (on) delete this.s.off
    else this.s.off = true
    this.save()
    this.log('weekly_count_choice', { counted: on })
    if (on && this.envOff) return COUNT_ENV_OFF_TEXT
    return on ? COUNT_ON_TEXT : COUNT_OFF_TEXT
  }

  /** What "settings" says, or null where nothing is ever counted (a stand-in, a test). */
  note(): string | null {
    if (!this.active) return null
    if (this.envOff) return COUNT_NOTE_SETTING_OFF
    return this.counted() ? COUNT_NOTE_ON : COUNT_NOTE_OFF
  }

  private save(): void {
    try {
      writeFileSync(this.file + '.tmp', JSON.stringify(this.s, null, 1) + '\n', { mode: 0o600 })
      renameSync(this.file + '.tmp', this.file)
    } catch (e) { this.log('weekly_count_save_failed', { error: String((e as Error).message).slice(0, 120) }) }
  }

  /**
   * The week's send, if it is due: called by the bridge's upkeep timer, never awaited by anything he waits on.
   * connectedForMs = how long WhatsApp has been connected now (0 = not connected); stillConnected is asked again right
   * before the send.
   */
  async tick(connectedForMs: number, stillConnected: () => boolean): Promise<CountResult> {
    if (!this.url || !this.counted() || this.sending) return 'skipped'
    if (!VERSION.test(this.version) || this.version.length > 32) return 'skipped'
    const now = this.now()
    const start = weekStart(now)
    if (now - start < EDGE_MS || start + 7 * DAY - now < EDGE_MS) return 'skipped'
    const week = isoWeek(now)
    if (this.s.week !== week) {
      // a new week: a new code, and nothing owed from a week that went by (no backlog)
      const from = start + EDGE_MS + Math.floor(Math.max(0, Math.min(1, this.rand())) * SPREAD_MS)
      this.s = { ...(this.s.off ? { off: true } : {}), week, code: this.newId(), notBefore: from, done: false, tries: 0, lastTryAt: 0 }
      this.save()
    }
    if (this.s.done || (this.s.tries ?? 0) >= MAX_TRIES || now < (this.s.notBefore ?? 0)) return 'skipped'
    if (connectedForMs < CONNECTED_FIRST_MS) return 'skipped'
    if (this.s.tries && now - (this.s.lastTryAt ?? 0) < Math.min(this.s.tries, 6) * 3600_000) return 'skipped'
    if (!stillConnected()) return 'skipped'
    this.sending = true
    const code = this.s.code!
    try {
      this.s.tries = (this.s.tries ?? 0) + 1
      this.s.lastTryAt = now
      this.save() // an attempt counts before it goes: a restart mid-send can't make a burst
      let r: CountResult = 'failed'
      try {
        const res = await this.fetchImpl(this.url, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, version: this.version }),
          signal: AbortSignal.timeout(this.timeoutMs),
        })
        const text = (await res.text()).slice(0, 2000)
        let j: any = null
        try { j = JSON.parse(text) } catch { /* not an answer we know */ }
        if (res.ok && j?.ok === true) r = j.capped ? 'capped' : j.duplicate ? 'duplicate' : 'stored'
      } catch { /* offline, slow, refused: tried again later this week */ }
      // the week is done only on a stored answer, and only for the code that went (the week may have turned meanwhile)
      if (this.s.code === code) {
        if (r !== 'failed') this.s.done = true
        this.s.last = r
        this.save()
      }
      this.log('weekly_count', { result: r, tries: this.s.tries })
      return r
    } finally { this.sending = false }
  }
}
