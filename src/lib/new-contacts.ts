// People he has no chat with yet, by phone number (17 Dec 2026, ported from the owner's own assistant, claude-whatsapp
// bffbff4 + 5e61603). His words there, 15 Dec 2026: "don't we have the ability to add people to contacts?", then "we
// should have the ability to send people a message even if we are not having them as a contact ... there's a
// wa.me/phone number".
//
// How it stays safe (the bridge holds every rule; the session only proposes):
//  - the session calls contact_add {name, phone} once. The bridge normalises the number, asks WhatsApp whether it is on
//    it, and keeps it in its own store (this table, in the state folder the session can't read). The answer carries
//    only the name and a "k<n>" ref; no answer or error ever repeats the number, to the session or to him;
//  - after that the name (or ref) works in send checks like a chat name: a message, a new group, adding to a group. He
//    reads the name marked "new contact, saved by number", never the number;
//  - strangers by number are exactly where cold campaigns live: every such check passes the cold bulk guard
//    (src/lib/spam.ts) like any other, and someone saved by number counts as someone who never wrote to him until
//    they do (Bridge.refuseCold);
//  - with "Ask before sending messages" off, a check that reaches someone saved by number goes at once only when his
//    own fresh words carry that very number (numberInWords): the name was the session's pick, so his naming the
//    person proves nothing about which number. Otherwise he sees it and says yes, as always.

import type { DatabaseSync } from 'node:sqlite'
import type { DraftItem } from './store.ts'

export class ContactError extends Error {}

/** A name that is really a phone number (WhatsApp for Mac names an unsaved person's chat by their number). */
export const numberLike = (name: string): boolean => (name.match(/\d/g) ?? []).length >= 5

/** A ref of someone saved by number. */
export const isContactRef = (ref: string): boolean => /^k\d+$/.test(String(ref ?? '').trim())

/**
 * An error as stored, reported or logged: never a phone number or WhatsApp id inside it (a failed send to someone
 * saved by number could otherwise put their number in his chat or the session's tools).
 */
export const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/\+?\d[\d\s-]{6,}\d(:\d+)?(@[\w.]+)?/g, '…').slice(0, 200)

/**
 * The digits WhatsApp knows the number by (country code first), or a reason in words that never repeats the number.
 * With + or 00 it already carries its country code and is used as given; without, `home` (his own country code, from
 * his own number) is put in front of a local number the way people write one there (with or without its trunk 0).
 */
export function normalizePhone(raw: unknown, home: string | null): string {
  let digits = String(raw ?? '').replace(/[\s().\-\u00a0]/g, '')
  const international = /^(\+|00)/.test(digits)
  digits = digits.replace(/^(\+|00)/, '')
  if (!/^\d+$/.test(digits)) throw new ContactError('phone must be a phone number (digits, with + and the country code if it is from another country)')
  if (!international) {
    // a local number with its trunk 0 (how most countries write one at home): the 0 goes
    if (/^0[1-9]\d{6,12}$/.test(digits)) digits = digits.slice(1)
    // a local number of his own country (10 digits or fewer): his country code in front. Longer and already starting
    // with his code: written with the code, just without the +. With no code known: India's 10-digit mobiles.
    if (home) { if (!(digits.length > 10 && digits.startsWith(home))) digits = home + digits }
    else if (/^[6-9]\d{9}$/.test(digits)) digits = '91' + digits
  }
  if (digits.length < 8 || digits.length > 15) throw new ContactError('phone does not look like a full number with its country code')
  return digits
}

/** His country code from his own number: the one WhatsApp numbers start with (best effort; null when unsure). */
export function homeCode(myPhone: string | null | undefined): string | null {
  const p = String(myPhone ?? '')
  if (!/^\d{8,15}$/.test(p)) return null
  for (const n of [1, 2, 3]) if (CODES.has(p.slice(0, n))) return p.slice(0, n)
  return null
}
// the country calling codes (ITU E.164), enough to tell where a number's code ends
const CODES = new Set(['1', '7', '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49', '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98',
  '211', '212', '213', '216', '218', '220', '221', '222', '223', '224', '225', '226', '227', '228', '229', '230', '231', '232', '233', '234', '235', '236', '237', '238', '239', '240', '241', '242', '243', '244', '245', '246', '248', '249', '250', '251', '252', '253', '254', '255', '256', '257', '258', '260', '261', '262', '263', '264', '265', '266', '267', '268', '269', '290', '291', '297', '298', '299',
  '350', '351', '352', '353', '354', '355', '356', '357', '358', '359', '370', '371', '372', '373', '374', '375', '376', '377', '378', '380', '381', '382', '383', '385', '386', '387', '389', '420', '421', '423',
  '500', '501', '502', '503', '504', '505', '506', '507', '508', '509', '590', '591', '592', '593', '594', '595', '596', '597', '598', '599', '670', '672', '673', '674', '675', '676', '677', '678', '679', '680', '681', '682', '683', '685', '686', '687', '688', '689', '690', '691', '692',
  '850', '852', '853', '855', '856', '880', '886', '960', '961', '962', '963', '964', '965', '966', '967', '968', '970', '971', '972', '973', '974', '975', '976', '977', '992', '993', '994', '995', '996', '998'])

/**
 * Did his own words carry this very number? Each number he wrote is read the way contact_add reads one (his country
 * code in front of a local number, a + or 00 number as given) and must be exactly the number WhatsApp knows: a local
 * number in his words never vouches for the same digits under another country code (fresh review). Used only to let a
 * check go at once with his asking switched off.
 */
export function numberInWords(digits: string, words: string[], home: string | null): boolean {
  for (const w of words) {
    for (const m of String(w ?? '').matchAll(/(?:\+|\b00)?\d[\d\s().\-\u00a0]{6,}\d/g)) {
      try { if (normalizePhone(m[0], home) === digits) return true } catch { /* not a phone number */ }
    }
  }
  return false
}

/**
 * His own words since `since`: the messages he typed or said in his own chat (their words or a voice note's
 * transcript), never one he forwarded (someone else's words) or one found late. Read from the bridge's own record of his messages.
 */
export function hisOwnWords(db: DatabaseSync, since: number): string[] {
  const rows = db.prepare("SELECT payload FROM held WHERE kind='message' AND at>=? ORDER BY id").all(since) as any[]
  const out: string[] = []
  for (const r of rows) {
    try {
      const p = JSON.parse(r.payload)
      // never a forward (someone else's words), nor a message picked up late (old news, never his fresh ask: backstop.ts)
      if (p?.forwarded || p?.late) continue
      const t = String(p?.text || p?.transcript || '').trim()
      if (t) out.push(t)
    } catch { /* an unreadable row: skipped */ }
  }
  return out
}

/** New numbers looked up on WhatsApp in a day, at most (looking up many is how spam lists are checked). */
export const LOOKUPS_PER_DAY = 20

/** Every "k<n>" ref a check reaches: a message, a file or forward, an action and whom it reaches, group members, people added. */
export function contactRefsOf(items: DraftItem[]): string[] {
  const out = new Set<string>()
  for (const i of items) {
    if (isContactRef(i.chatRef)) out.add(i.chatRef)
    if (i.kind === 'action') for (const r of i.reach ?? []) if (isContactRef(r.chatRef)) out.add(r.chatRef)
    if (i.kind === 'group') for (const m of i.members) if (isContactRef(m.chatRef)) out.add(m.chatRef)
    if (i.kind === 'manage') for (const p of i.people ?? []) if (isContactRef(p.chatRef)) out.add(p.chatRef)
  }
  return [...out]
}

export type SavedContact = { ref: string; name: string; jid: string }

/** The bridge's own list of people saved by number. The number lives only here, as their WhatsApp id. */
export class NewContacts {
  private db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
    db.exec('CREATE TABLE IF NOT EXISTS new_contacts (n INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, jid TEXT NOT NULL UNIQUE, added_at INTEGER NOT NULL)')
    db.exec('CREATE TABLE IF NOT EXISTS number_lookups (at INTEGER NOT NULL)')
  }
  /** One more lookup on WhatsApp, if the day's cap allows it (counted whether or not the number is on WhatsApp). */
  lookupAllowed(now: number): boolean {
    this.db.prepare('DELETE FROM number_lookups WHERE at<?').run(now - 24 * 3600_000)
    const n = Number((this.db.prepare('SELECT COUNT(*) n FROM number_lookups').get() as any).n)
    if (n >= LOOKUPS_PER_DAY) return false
    this.db.prepare('INSERT INTO number_lookups(at) VALUES(?)').run(now)
    return true
  }
  /**
   * Saves (or renames) a contact by its WhatsApp id. One row per id: saving the same number again under another name
   * renames it. Two numbers may not share a name (case-insensitive), so a name always means one person.
   */
  save(name: string, jid: string, at: number): { ref: string; name: string; renamed: boolean; existed: boolean } {
    const clash = this.db.prepare('SELECT n FROM new_contacts WHERE name = ? COLLATE NOCASE AND jid <> ?').get(name, jid) as any
    if (clash) throw new ContactError(`another contact saved by number is already called "${name}" (k${clash.n}); pick a name that tells them apart`)
    const old = this.db.prepare('SELECT n, name FROM new_contacts WHERE jid = ?').get(jid) as any
    if (old) {
      if (old.name !== name) this.db.prepare('UPDATE new_contacts SET name=? WHERE n=?').run(name, old.n)
      return { ref: `k${old.n}`, name, renamed: old.name !== name, existed: true }
    }
    const r = this.db.prepare('INSERT INTO new_contacts(name,jid,added_at) VALUES(?,?,?)').run(name, jid, at)
    return { ref: `k${Number(r.lastInsertRowid)}`, name, renamed: false, existed: false }
  }
  /** A saved contact by its "k<n>" ref or its exact name (case-insensitive, spaces squeezed). */
  find(nameOrRef: string): SavedContact | null {
    const t = String(nameOrRef ?? '').replace(/\s+/g, ' ').trim()
    const m = /^k(\d+)$/.exec(t)
    const r = (m ? this.db.prepare('SELECT n,name,jid FROM new_contacts WHERE n=?').get(Number(m[1]))
      : this.db.prepare('SELECT n,name,jid FROM new_contacts WHERE name = ? COLLATE NOCASE').get(t)) as any
    return r ? { ref: `k${r.n}`, name: r.name, jid: r.jid } : null
  }
}
