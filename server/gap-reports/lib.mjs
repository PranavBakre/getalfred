// The shape of a report from an Alfred install, checked again here after Alfred checked it on the person's Mac
// (src/lib/gap-reports.ts holds the same rules; test.mjs and Alfred's test/gap-reports.test.ts keep them in step).
//
// A report is exactly { install, version, kind, line }:
//   install  a random id made once on that Mac (a v4 uuid), never their phone number or name
//   version  Alfred's version, e.g. "0.10.0"
//   kind     "gap" (something Alfred couldn't do) or "abuse" (Alfred refused a bulk message campaign)
//   line     gap: one short lowercase line about the kind of ability, only words from words.txt ("make a whatsapp voice
//            call"); abuse: the fixed line with a count ("refused: bulk messages to people who never wrote (same words to 4)")
// Stored: those four and the date (no time, no IP address, no request headers).

import { readFileSync } from 'node:fs'

export const MAX_BODY = 1024
export const MAX_LINE = 80
/** At most this many a day per install, by kind (Alfred itself keeps to the same). */
export const KIND_CAP = { gap: 5, abuse: 3 }

/** The only words a gap line may use: the same list Alfred ships (src/lib/gap-words.txt). */
export const WORDS = new Set(readFileSync(new URL('./words.txt', import.meta.url), 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')))
export const ABUSE_RE = /^refused: bulk messages to people who never wrote \((?:same words to \d{1,4}|\d{1,4} people in a day)\)$/

/** Why a gap line can't be kept, or null when it can (the same order of checks as Alfred's, without the names it knows). */
export function lineProblem(raw) {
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
  }
  return null
}

/** The line as it is sent and stored: one space between words, lowercase. */
export const cleanLine = raw => String(raw).replace(/\s+/g, ' ').trim().toLowerCase()

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,4}(?:-[0-9a-z.]{1,20})?$/

/** { report } when the body is a report, or { status, error } when it is not. */
export function checkReport(text) {
  if (typeof text !== 'string' || text.length > MAX_BODY) return { status: 413, error: 'too big' }
  let j
  try { j = JSON.parse(text) } catch { return { status: 400, error: 'not JSON' } }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { status: 400, error: 'not an object' }
  const keys = Object.keys(j).sort().join(',')
  if (keys !== 'install,kind,line,version') return { status: 400, error: 'expected exactly install, version, kind and line' }
  if (j.kind !== 'gap' && j.kind !== 'abuse') return { status: 400, error: 'kind must be gap or abuse' }
  if (typeof j.install !== 'string' || !UUID.test(j.install)) return { status: 400, error: 'install must be a random v4 uuid' }
  if (typeof j.version !== 'string' || !VERSION.test(j.version)) return { status: 400, error: 'version must look like 0.10.1' }
  if (typeof j.line !== 'string') return { status: 400, error: 'line must be text' }
  if (j.kind === 'abuse') {
    if (!ABUSE_RE.test(j.line)) return { status: 400, error: 'an abuse line is only the fixed one with a count' }
  } else {
    if (j.line !== cleanLine(j.line)) return { status: 400, error: 'line must be lowercase, one space between words' }
    const p = lineProblem(j.line)
    if (p) return { status: 400, error: `line ${p}` }
  }
  return { report: { install: j.install, version: j.version, kind: j.kind, line: j.line } }
}

/**
 * Limits kept in this instance's memory (no file listing, which the free storage plan counts), reset each day.
 * Alfred itself sends at most 5 gap and 3 abuse lines a day per install; these stop a flood before anything is stored.
 */
export class Limits {
  constructor({ perInstall = 8, perAddress = 20, perDay = 100 } = {}, now = () => Date.now()) {
    Object.assign(this, { perInstall, perAddress, perDay, now })
    this.day = ''
    this.reset()
  }
  reset() { this.byInstall = new Map(); this.byAddress = new Map(); this.total = 0 }
  /** true = allowed (and counted). address is only held in memory for today, never stored. */
  take(install, address) {
    const day = new Date(this.now()).toISOString().slice(0, 10)
    if (day !== this.day) { this.day = day; this.reset() }
    const i = this.byInstall.get(install) ?? 0, a = this.byAddress.get(address) ?? 0
    if (this.total >= this.perDay || i >= this.perInstall || a >= this.perAddress) return false
    this.byInstall.set(install, i + 1); this.byAddress.set(address, a + 1); this.total++
    return true
  }
}

/** The whole request, with the store passed in (tests use a fake one). */
export async function handle(request, { limits, store, now = () => Date.now() }) {
  if (request.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 })
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return Response.json({ error: 'send JSON' }, { status: 415 })
  const len = Number(request.headers.get('content-length') ?? 0)
  if (len > MAX_BODY) return Response.json({ error: 'too big' }, { status: 413 })
  const text = await readCapped(request, MAX_BODY)
  const r = checkReport(text)
  if (!r.report) return Response.json({ error: r.error }, { status: r.status })
  const address = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  if (!limits.take(r.report.install, address)) return Response.json({ error: 'too many today' }, { status: 429 })
  const date = new Date(now()).toISOString().slice(0, 10)
  // the day's cap per install and kind, kept in the store itself (survives restarts and other instances): slot n is
  // a file that can be made only once; all slots taken = over the cap
  const { install, kind } = r.report
  for (let n = 0; n < KIND_CAP[kind]; n++) {
    try {
      await store.save(`r/${date}/${install}-${kind}-${n}.json`, JSON.stringify({ date, ...r.report }))
      return Response.json({ ok: true }, { status: 202 })
    } catch (e) {
      if (e?.exists) continue
      return Response.json({ error: 'could not keep it right now' }, { status: 503 })
    }
  }
  return Response.json({ error: 'too many today' }, { status: 429 })
}

/** The body as text, at most max bytes (a bigger one comes back too long, so checkReport refuses it). */
async function readCapped(request, max) {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks = []
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    n += value.length
    if (n > max) { await reader.cancel().catch(() => {}); return 'x'.repeat(max + 1) }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map(c => Buffer.from(c))))
}

// ---------------------------------------------------------------------------------------------------------------------
// The weekly count (POST /api/alive): how many Alfreds are running (17 Dec 2026; reviewed by GPT-6.3 Astra, the owner
// picked "A. Quiet"). Alfred's side: src/lib/live-count.ts.
//
// A count is exactly { code, version }: code = a random v4 uuid the Mac makes fresh each week (never its gap-report
// install id, so the two can't be matched up), version = Alfred's version. Kept as one private file per code per ISO
// week (UTC), a/<week>/<code>.json, holding only the version. Made once: the same code again is fine and stores nothing
// new. Blob deletes it by itself after ALIVE_TTL_DAYS. No address, time or headers are kept (the address is held in this
// instance's memory for the day's limits only, as for gap reports).
// The weekly cap holds across instances: before a new code is kept, the week's files are counted in the store itself (one
// list; the in-memory limits are per instance). Past the cap nothing more is stored that week, the week is marked capped
// (c/<week>.json) and every later post that week gets "capped" without touching the store. Why: the free plan's 2,000
// advanced operations a month are shared with the gap reports, and going over turns the store off for 30 days. A new
// code costs 3 (the count, the file, its expiry): the default cap of 100 a week is at most ~1,300 a month; past a cap
// of ~140 the budget runs out, so a bigger cap needs a paid Blob plan first. Never above 1,000 (one list page).

export const ALIVE_TTL_DAYS = 14
export const ALIVE_DEFAULT_CAP = 100
const ALIVE_VERSION_MAX = 32

/** The ISO week of a moment, in UTC: "2026-W51" (Alfred's src/lib/live-count.ts isoWeek is the same; its test checks). */
export function isoWeek(ms) {
  const d = new Date(ms)
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const jan1 = Date.UTC(t.getUTCFullYear(), 0, 1)
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - jan1) / 86_400_000 + 1) / 7)).padStart(2, '0')}`
}

/** { alive } when the body is exactly { code, version }, or { status, error }. */
export function checkAlive(text) {
  if (typeof text !== 'string' || text.length > MAX_BODY) return { status: 413, error: 'too big' }
  let j
  try { j = JSON.parse(text) } catch { return { status: 400, error: 'not JSON' } }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { status: 400, error: 'not an object' }
  if (Object.keys(j).sort().join(',') !== 'code,version') return { status: 400, error: 'expected exactly code and version' }
  if (typeof j.code !== 'string' || !UUID.test(j.code)) return { status: 400, error: 'code must be a random v4 uuid' }
  if (typeof j.version !== 'string' || j.version.length > ALIVE_VERSION_MAX || !VERSION.test(j.version)) return { status: 400, error: 'version must look like 0.10.1' }
  return { alive: { code: j.code, version: j.version } }
}

/**
 * The whole request. store: week(prefix, limit) -> { count, paths } (the week's files, at most limit), create(path, body)
 * (throws { exists: true } when the file is there), markCapped(path). memo: this instance's memory of capped weeks.
 * off: the owner's switch (ALIVE_OFF=1): nothing read or stored, every post answered "capped".
 */
export async function handleAlive(request, { limits, store, now = () => Date.now(), cap: wanted = ALIVE_DEFAULT_CAP, memo = { capped: new Set() }, off = false }) {
  const cap = Math.max(1, Math.min(1000, Math.floor(wanted))) // one list page counts the week (1,000 at most)
  if (request.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 })
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return Response.json({ error: 'send JSON' }, { status: 415 })
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return Response.json({ error: 'too big' }, { status: 413 })
  const r = checkAlive(await readCapped(request, MAX_BODY))
  if (!r.alive) return Response.json({ error: r.error }, { status: r.status })
  if (off) return Response.json({ ok: true, capped: true })
  const address = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  if (!limits.take(r.alive.code, address)) return Response.json({ error: 'too many today' }, { status: 429 })
  const week = isoWeek(now())
  if (memo.capped.has(week)) return Response.json({ ok: true, capped: true })
  const path = `a/${week}/${r.alive.code}.json`
  let have
  try { have = await store.week(`a/${week}/`, cap) } catch { return Response.json({ error: 'could not count right now' }, { status: 503 }) }
  if (have.paths.includes(path)) return Response.json({ ok: true, duplicate: true })
  if (have.count >= cap) {
    memo.capped.add(week)
    try { await store.markCapped(`c/${week}.json`) } catch { /* already marked, or marked by the next post */ }
    return Response.json({ ok: true, capped: true })
  }
  try {
    await store.create(path, JSON.stringify({ version: r.alive.version }))
  } catch (e) {
    if (e?.exists) return Response.json({ ok: true, duplicate: true })
    return Response.json({ error: 'could not keep it right now' }, { status: 503 })
  }
  return Response.json({ ok: true, stored: true }, { status: 201 })
}

// ---------------------------------------------------------------------------------------------------------------------
// Problem reports (POST /api/problem): an update failed on some Mac (17 Dec 2026), or, since 0.11.3 (18 Dec 2026),
// something else broke there. The owner: "Each Mac runs these tests before they accept an update, don't you think that's
// a little too much? And if something breaks, then they should tell us, and we can auto fix it." Then, 18 Dec: "alfred is
// still not working on others btw. how do we actually debug this? how can other devices send us anon errors?" Alfred's
// side: src/lib/problem-report.ts and src/lib/break-report.ts (the same shapes; its test checks both).
//
// A report is exactly { version, from, step, macos, chip, node, error, code, at }: versions, where it failed (a fixed
// word: an update's step, or setup, crash, whatsapp, stuck, claude, unanswered), macOS/chip/node versions, and the
// error's kind, code and place in Alfred's code as names only, never its words. No install id. Kept: those and the date,
// one private file each (p/<date>/<random>.json), deleted by Blob itself after PROBLEM_TTL_DAYS (the owner's Mac copies
// them and deletes them sooner). No address, time or headers.
// At most PROBLEM_DAILY_CAP kept a day across instances (the day's files are counted in the store first, as the weekly
// count does). A kept report costs 3 of the free Blob plan's 2,000 advanced operations a month (the count, the file, its
// expiry), shared with the gap reports, the weekly count (~1,300 at its cap of 100 a week) and the owner's pull (a
// listing every 3 hours, ~240): 4 a day is at most ~370 (fresh reviews, 17 and 18 Dec 2026: 8 would put the store past
// 2,000 at the weekly count's cap). Each Mac tells each kind once per release, so a day fills only with new news, and a
// Mac told "full today" tries again the next day. Reports carry no install id, so made-up ones can fill a day; the fixer
// acts only on a failure it reproduces in the released code. Past the cap: 429, never "kept". PROBLEM_OFF=1 turns it
// off.

export const PROBLEM_KEYS = ['version', 'from', 'step', 'macos', 'chip', 'node', 'error', 'code', 'at']
// an update's steps (bin/cli), then what else can break (0.11.3): setup, the program crashing, WhatsApp, a part the
// watchdog could not bring back, Claude refusing, a message left with no answer
export const PROBLEM_STEPS = ['parts', 'start', 'updater', 'services', 'bridge', 'stayed', 'settings', 'setup', 'crash', 'whatsapp', 'stuck', 'claude', 'unanswered']
export const PROBLEM_TTL_DAYS = 30
export const PROBLEM_DAILY_CAP = 4
const PROBLEM_SHAPES = {
  version: VERSION,
  from: VERSION,
  step: new RegExp(`^(?:${PROBLEM_STEPS.join('|')})$`),
  macos: /^(?:\d{1,2}(?:\.\d{1,2}){0,2})?$/,
  chip: /^(?:arm64|x64)?$/,
  // "" only when a setup stops before node is there
  node: /^(?:\d{1,3}\.\d{1,3}\.\d{1,3})?$/,
  error: /^(?:(?:[A-Z][A-Za-z0-9]{0,30})?(?:Error|Exception)|npm|zsh)?$/,
  code: /^(?:[A-Z][A-Z0-9_]{1,39})?$/,
  at: /^(?:(?:src|scripts|bin)(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,60}){1,4}(?::\d{1,6})?)?$/,
}

/** { problem } when the body is exactly the nine fields in their shapes, or { status, error }. */
export function checkProblem(text) {
  if (typeof text !== 'string' || text.length > MAX_BODY) return { status: 413, error: 'too big' }
  let j
  try { j = JSON.parse(text) } catch { return { status: 400, error: 'not JSON' } }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { status: 400, error: 'not an object' }
  if (Object.keys(j).sort().join(',') !== [...PROBLEM_KEYS].sort().join(',')) return { status: 400, error: `expected exactly ${PROBLEM_KEYS.join(', ')}` }
  for (const k of PROBLEM_KEYS) {
    if (typeof j[k] !== 'string' || !PROBLEM_SHAPES[k].test(j[k])) return { status: 400, error: `${k} is not the expected shape` }
  }
  return { problem: Object.fromEntries(PROBLEM_KEYS.map(k => [k, j[k]])) }
}

/**
 * The whole request. store: day(prefix, limit) -> { count } (the day's files, at most limit), create(path, body).
 * memo: this instance's memory of capped days. off: the owner's switch (PROBLEM_OFF=1): nothing read or stored.
 */
export async function handleProblem(request, { limits, store, now = () => Date.now(), cap: wanted = PROBLEM_DAILY_CAP, memo = { capped: new Set() }, off = false, id = () => crypto.randomUUID().slice(0, 12) }) {
  const cap = Math.max(1, Math.min(1000, Math.floor(wanted)))
  if (request.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 })
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return Response.json({ error: 'send JSON' }, { status: 415 })
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return Response.json({ error: 'too big' }, { status: 413 })
  const r = checkProblem(await readCapped(request, MAX_BODY))
  if (!r.problem) return Response.json({ error: r.error }, { status: r.status })
  if (off) return Response.json({ error: 'off' }, { status: 503 })
  const address = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  const p = r.problem
  if (!limits.take(`${p.version} ${p.step} ${p.error} ${p.code} ${p.at}`, address)) return Response.json({ error: 'too many today' }, { status: 429 })
  const date = new Date(now()).toISOString().slice(0, 10)
  if (memo.capped.has(date)) return Response.json({ error: 'full today' }, { status: 429 })
  let have
  try { have = await store.day(`p/${date}/`, cap) } catch { return Response.json({ error: 'could not count right now' }, { status: 503 }) }
  if (have.count >= cap) { memo.capped.add(date); return Response.json({ error: 'full today' }, { status: 429 }) }
  try {
    await store.create(`p/${date}/${id()}.json`, JSON.stringify({ date, ...p }))
  } catch {
    return Response.json({ error: 'could not keep it right now' }, { status: 503 })
  }
  return Response.json({ ok: true, stored: true }, { status: 201 })
}
