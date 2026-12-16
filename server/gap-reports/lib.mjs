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
