// Your changes: what each person changed in their Alfred, kept through every update, and told after one.
//
// The owner's words, 16 Dec 2026: "whenever we push a new code update ... If someone has customised a feature for
// them, and a new update shouldn't break it, their existing customization should stay. We need to have updates in this
// way for every single thing" and "Alfred should tell them that hey, new Alfred update has these things ... We already
// have this customised, so I didn't want to revert. ... This is not previous to the update. This is after the auto
// update hits."
//
// What can be changed, and where it lives:
//  - parts switched on or off, his rules, the reply prefix, the model and its effort: <state>/kit-settings.json. An update
//    keeps that file, but it can't tell what he chose from what setup saved as the default, so a release that changed
//    a default reached nobody, and a one-time migration could undo a choice (0.6.1's switch-on did). This file keeps
//    WHAT HE CHOSE, with when and how, apart from the values.
//  - his add-ons (<home>/.alfred/addons), what he likes (preferences, job guides), the brief's own file, his notebook:
//    outside every version folder; updates never touch them.
//
// The rule every release keeps (test/your-changes.test.ts holds it): a release that changes a default lists it in
// CHANGES. At the bridge's first start on that version (after the update, never before), each listed change reaches
// everyone who never chose that thing themselves; anyone who did keeps their own, and hears once, in the same message as
// what's new, what the update changed and that theirs was kept, with the words that take the new one.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_LABELS, DEFAULTS, FEATURE_NAMES, type Feature, type KitSettings } from './features.ts'
import { RULE_NAMES, type Rule, ruleLabel } from './rules.ts'

export const YOUR_CHANGES_FILE = 'your-changes.json'

/** One thing he can change: a part, a rule, or one of the session's settings. */
export type Key = `part:${Feature}` | `rule:${Rule}` | 'prefix' | 'model' | 'effort'
export type Value = boolean | string
/** How the choice was made: his typed words, his yes to the bridge's question, the session on his words (only ever to ask again or switch off), Terminal, or found at the first start of this code (before = it differed from the default then). */
export type How = 'typed' | 'yes' | 'session' | 'terminal' | 'before' | 'took-new'
export type Choice = { value: Value; at: string; how: How; version: string }
/** An update changed something he had chosen: his was kept, and he was told how to take the new one. */
export type Offer = { key: Key; to: Value; yours: Value; what: string; version: string; at: string; answer?: 'took' | 'kept' }
export type Ledger = { version: 1; choices: Partial<Record<Key, Choice>>; seenVersion?: string; offers: Offer[] }

/**
 * What each release changed in what people get by default. EVERY release that changes a default (a part on or off by
 * default, a rule, the reply prefix, the model) adds a line here, or test/your-changes.test.ts fails. `what` is plain
 * words for the person: what the new default does ("the morning brief is off unless you turn it on"). An empty list =
 * no release since 0.10.0 changed a default.
 */
export type ReleaseChange = { version: string; key: Key; to: Value; what: string }
export const CHANGES: ReleaseChange[] = []

/** The record began with 0.10.0: on a Mac's first run of it, every listed change after this version counts. */
const FIRST_VERSION_BEFORE = '0.9.999'
/** An offer he never answered goes quiet after this long; a bare "use the new one" only right after it was made. */
export const OFFER_OPEN_MS = 30 * 24 * 3600_000
export const OFFER_BARE_MS = 24 * 3600_000

export const KEYS: Key[] = [...FEATURE_NAMES.map(f => `part:${f}` as Key), ...RULE_NAMES.map(r => `rule:${r}` as Key), 'prefix', 'model', 'effort']

export function valueOf(s: KitSettings, k: Key): Value {
  if (k.startsWith('part:')) return s.features[k.slice(5) as Feature]
  if (k.startsWith('rule:')) return s.rules[k.slice(5) as Rule] !== false
  return k === 'prefix' ? s.replyPrefix : k === 'model' ? s.model : s.effort
}

export function withValue(s: KitSettings, k: Key, v: Value): KitSettings {
  if (k.startsWith('part:')) return { ...s, features: { ...s.features, [k.slice(5)]: v === true } }
  if (k.startsWith('rule:')) return { ...s, rules: { ...s.rules, [k.slice(5)]: v === true } }
  return k === 'prefix' ? { ...s, replyPrefix: String(v) } : k === 'model' ? { ...s, model: String(v) } : { ...s, effort: String(v) }
}

/** What he calls it in the chat ("Ask before sending messages", "People notes", "the model"). */
export function labelOfKey(k: Key): string {
  if (k.startsWith('part:')) return CHAT_LABELS.find(([f]) => f === k.slice(5))?.[1].replace(/ at \d+$/, '') ?? k.slice(5)
  if (k.startsWith('rule:')) return ruleLabel(k.slice(5) as Rule)
  return k === 'prefix' ? 'Reply prefix' : k === 'model' ? 'Model' : 'Effort'
}

const sayValue = (k: Key, v: Value) => typeof v === 'boolean' ? (v ? 'on' : 'off') : k === 'prefix' ? (String(v).trim() ? `"${String(v).trim()}"` : 'none') : String(v)

export function readLedger(stateDir: string): Ledger {
  try {
    const j = JSON.parse(readFileSync(join(stateDir, YOUR_CHANGES_FILE), 'utf8'))
    if (j && typeof j === 'object' && j.choices && typeof j.choices === 'object') {
      const choices: Ledger['choices'] = {}
      for (const k of KEYS) {
        const c = j.choices[k]
        if (c && (typeof c.value === 'boolean' || typeof c.value === 'string') && typeof c.at === 'string') choices[k] = { value: c.value, at: c.at, how: c.how ?? 'before', version: String(c.version ?? '') }
      }
      const offers = Array.isArray(j.offers) ? j.offers.filter((o: any) => o && KEYS.includes(o.key) && typeof o.what === 'string' && o.yours !== undefined) : []
      return { version: 1, choices, offers, ...(typeof j.seenVersion === 'string' ? { seenVersion: j.seenVersion } : {}) }
    }
  } catch { /* none yet, or unreadable: a fresh one (the next start fills it from the settings) */ }
  return { version: 1, choices: {}, offers: [] }
}

export function ledgerExists(stateDir: string): boolean {
  return existsSync(join(stateDir, YOUR_CHANGES_FILE))
}

export function writeLedger(stateDir: string, l: Ledger): void {
  const p = join(stateDir, YOUR_CHANGES_FILE)
  writeFileSync(p + '.tmp', JSON.stringify(l, null, 2) + '\n', { mode: 0o600 })
  renameSync(p + '.tmp', p)
}

/** He changed something himself: it is his from now on, whatever later releases change. Back to the default stays his choice too. */
export function recordChoice(stateDir: string, k: Key, value: Value, how: How, version: string, now = new Date()): void {
  const l = readLedger(stateDir)
  l.choices[k] = { value, at: now.toISOString(), how, version }
  // an open offer about it is answered by this
  for (const o of l.offers) if (o.key === k && !o.answer) o.answer = value === o.to ? 'took' : 'kept'
  writeLedger(stateDir, l)
}

/** Dotted versions compared as numbers: -1, 0, 1. */
export function vcmp(a: string, b: string): number {
  const x = a.split(/[.-]/).map(n => parseInt(n, 10) || 0), y = b.split(/[.-]/).map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d < 0 ? -1 : 1 }
  return 0
}

export type AfterUpdate = {
  /** the settings to save (null = nothing changed) */
  settings: KitSettings | null
  /** releases' changes that reached him: he never chose that thing */
  applied: ReleaseChange[]
  /** releases' changes he did NOT get, because he had chosen otherwise: he hears these once */
  kept: Offer[]
  /** his choices an older version had dropped from the settings file (a rollback): put back */
  restored: Key[]
  /** this ran for the first time on this Mac: his choices so far were noted from the settings */
  seeded: Key[]
}

/**
 * At the bridge's start. Runs once per version (after an update, a rollback and back, or the first start of this code):
 *  1. the first time: every setting that differs from today's default is noted as his (how 'before');
 *  2. a choice of his that the settings no longer show (an older version saved over it) is put back;
 *  3. each release change since the last version this ran on reaches him, unless he chose that thing: then his stays and
 *     he is told (`kept`).
 * Pure apart from reading and writing the record; the caller saves the settings and tells him.
 */
export function afterUpdate(stateDir: string, s: KitSettings, version: string, changes: ReleaseChange[] = CHANGES, now = new Date()): AfterUpdate {
  const l = readLedger(stateDir)
  const out: AfterUpdate = { settings: null, applied: [], kept: [], restored: [], seeded: [] }
  if (l.seenVersion === version) return out
  let next = s
  if (!ledgerExists(stateDir)) {
    for (const k of KEYS) {
      const v = valueOf(s, k)
      if (v !== valueOf(DEFAULTS, k)) { l.choices[k] = { value: v, at: now.toISOString(), how: 'before', version: '' }; out.seeded.push(k) }
    }
  } else {
    for (const k of KEYS) {
      const c = l.choices[k]
      if (c && valueOf(next, k) !== c.value) { next = withValue(next, k, c.value); out.restored.push(k) }
    }
  }
  // a Mac that ran this before: the releases after that one; the first time: every release since this record began
  // (0.10.0), so a Mac that skipped one still gets its changes (fresh review)
  const from = l.seenVersion ?? FIRST_VERSION_BEFORE
  for (const c of changes) {
    if (!(vcmp(c.version, from) > 0 && vcmp(c.version, version) <= 0)) continue
    const mine = l.choices[c.key]
    if (mine && mine.value !== c.to) {
      const o: Offer = { key: c.key, to: c.to, yours: mine.value, what: c.what, version: c.version, at: now.toISOString() }
      l.offers = l.offers.filter(x => x.key !== c.key || x.answer) // a newer change replaces an open offer about the same thing
      l.offers.push(o)
      out.kept.push(o)
      continue
    }
    if (valueOf(next, c.key) !== c.to) next = withValue(next, c.key, c.to)
    out.applied.push(c)
  }
  if (next !== s) out.settings = next
  l.seenVersion = version
  writeLedger(stateDir, l)
  return out
}

/** The lines added under what's new: what the update changed that he had set his own way, and how to take the new one. */
export function keptText(kept: Offer[]): string {
  if (!kept.length) return ''
  const lines = kept.map(o => `• ${labelOfKey(o.key)}: yours stays ${sayValue(o.key, o.yours)}. For everyone else it is now ${sayValue(o.key, o.to)}: ${o.what.replace(/[.\s]+$/, '')}.`)
  const take = kept.length === 1
    ? `Want the new one? Say 'use the new ${labelOfKey(kept[0]!.key).toLowerCase()}'. Or leave it as it is.`
    : `Want a new one? Say 'use the new' and its name, like 'use the new ${labelOfKey(kept[0]!.key).toLowerCase()}'. Or leave them as they are.`
  return [`You changed ${kept.length === 1 ? 'this' : 'these'} yourself, so I left ${kept.length === 1 ? 'it' : 'them'} as you set ${kept.length === 1 ? 'it' : 'them'}:`, ...lines, take].join('\n')
}

/** "use the new people notes", "take the new ask before sending messages": the offer he means, or null. */
export function parseTakeNew(text: string, open: Offer[], now = Date.now()): Offer | null {
  const m = text.toLowerCase().replace(/[’']/g, "'").replace(/[.!?]+$/g, '').replace(/\s+/g, ' ').trim()
    .match(/^(?:please |ok |okay |yes,? )?(?:use|take|switch to|get|i'll take|give me) the new\b\s*(?:(?:one|version|setting)\b\s*)?(?:(?:for|of)\s+)?(.*)$/)
  if (!m) return null
  const what = m[1]!.replace(/^(?:the|my|your) /, '').trim()
  const live = open.filter(o => !o.answer)
  // "use the new one" weeks later could mean anything: bare, only for the one offer made in the last day (fresh review)
  if (!what) return live.length === 1 && now - Date.parse(live[0]!.at) < OFFER_BARE_MS ? live[0]! : null
  return live.find(o => labelOfKey(o.key).toLowerCase() === what || labelOfKey(o.key).toLowerCase().startsWith(what)) ?? null
}

/** Offers he has not answered. */
export const openOffers = (stateDir: string, now = Date.now()): Offer[] => readLedger(stateDir).offers.filter(o => !o.answer && now - Date.parse(o.at) < OFFER_OPEN_MS)

/** He took the new one: it is applied by the caller; here it is noted as his choice (so later releases keep it too). */
export function tookNew(stateDir: string, o: Offer, version: string, now = new Date()): void {
  recordChoice(stateDir, o.key, o.to, 'took-new', version, now)
}
