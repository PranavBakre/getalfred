// node --test test.mjs (not part of Alfred's own tests: those run on people's Macs at every update, and this folder is
// not in the package)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALIVE_DEFAULT_CAP, Limits, PROBLEM_DAILY_CAP, checkAlive, checkProblem, checkReport, handle, handleAlive, handleProblem, isoWeek, lineProblem } from './lib.mjs'

const install = '3f2c9a4e-8b1d-4c6e-9f0a-1b2c3d4e5f60'
const body = (o) => JSON.stringify({ install, version: '0.10.0', kind: 'gap', line: 'make a whatsapp voice call', ...o })
const req = (text, { method = 'POST', type = 'application/json', ip = '1.2.3.4' } = {}) =>
  new Request('https://x.test/api/gap', { method, headers: { 'content-type': type, 'x-forwarded-for': ip, 'user-agent': 'secret-agent' }, ...(method === 'POST' ? { body: text } : {}) })
const fakeStore = () => { const saved = []; return { saved, save: async (p, b) => { if (saved.some(x => x.p === p)) throw Object.assign(new Error('exists'), { exists: true }); saved.push({ p, b: JSON.parse(b) }) } } }

test('a gap line: only words from the list, no names, numbers, links or @', () => {
  assert.match(lineProblem('send my pan card to rahul'), /not on the list/)
  assert.match(lineProblem('call rahul in delhi'), /not on the list/)
  assert.match(lineProblem('share my hiv test result'), /not on the list/)
  assert.match(lineProblem('pay 5000 to the landlord'), /number/)
  assert.match(lineProblem('open example.com for me'), /link/)
  assert.match(lineProblem('email someone@site'), /@/)
  assert.match(lineProblem('x'.repeat(81) + ' y'), /longer than 80/)
  assert.match(lineProblem('convert a video to mp3'), /number/, 'no digit at all')
  for (const l of ['make a whatsapp voice call', 'book a cab', 'send a pdf to a group']) assert.equal(lineProblem(l), null, l)
})

test('the endpoint takes exactly install, version, kind and a clean line; an abuse line only in its fixed shape', () => {
  assert.ok(checkReport(body({})).report)
  assert.equal(checkReport(body({ line: 'Make a WhatsApp voice call' })).status, 400, 'not lowercased')
  assert.equal(checkReport(body({ install: 'my-phone-9820012345' })).status, 400)
  assert.equal(checkReport(body({ version: 'latest; drop' })).status, 400)
  assert.equal(checkReport(body({ kind: 'other' })).status, 400)
  assert.equal(checkReport(JSON.stringify({ install, version: '0.10.0', line: 'make a call' })).status, 400, 'no kind')
  assert.equal(checkReport(JSON.stringify({ install, version: '0.10.0', kind: 'gap', line: 'make a call', name: 'Rahul' })).status, 400, 'an extra field')
  assert.ok(checkReport(body({ kind: 'abuse', line: 'refused: bulk messages to people who never wrote (same words to 4)' })).report)
  assert.ok(checkReport(body({ kind: 'abuse', line: 'refused: bulk messages to people who never wrote (12 people in a day)' })).report)
  assert.equal(checkReport(body({ kind: 'abuse', line: 'refused: bulk messages to rahul' })).status, 400, 'an abuse line is only the fixed one')
  assert.equal(checkReport(body({ kind: 'gap', line: 'refused: bulk messages to people who never wrote (same words to 4)' })).status, 400, 'not a gap line')
  assert.equal(checkReport('not json').status, 400)
  assert.equal(checkReport('[1]').status, 400)
  assert.equal(checkReport('x'.repeat(2000)).status, 413)
})

test('junk is refused and nothing is stored', async () => {
  const store = fakeStore(), limits = new Limits()
  assert.equal((await handle(req(body({}), { method: 'GET' }), { limits, store })).status, 405)
  assert.equal((await handle(req(body({}), { type: 'text/plain' }), { limits, store })).status, 415)
  assert.equal((await handle(req('{"install":1}'), { limits, store })).status, 400)
  assert.equal((await handle(req(JSON.stringify({ install, version: '0.10.0', kind: 'gap', line: 'x'.repeat(1200) })), { limits, store })).status, 413)
  assert.equal(store.saved.length, 0)
})

test('a good report is stored as exactly the four fields and the date: no time, no address, no headers', async () => {
  const store = fakeStore()
  const r = await handle(req(body({})), { limits: new Limits(), store, now: () => Date.parse('2026-12-16T14:00:00Z') })
  assert.equal(r.status, 202)
  assert.equal(store.saved.length, 1)
  assert.equal(store.saved[0].p, `r/2026-12-16/${install}-gap-0.json`)
  assert.deepEqual(store.saved[0].b, { date: '2026-12-16', install, version: '0.10.0', kind: 'gap', line: 'make a whatsapp voice call' })
  assert.doesNotMatch(JSON.stringify(store.saved[0]), /1\.2\.3\.4|secret-agent|14:00/)
})

test('over the limit is refused before anything is stored: per install, per address, per day, each on its own', async () => {
  let now = Date.parse('2026-12-16T10:00:00Z')
  const id = n => `${n}f2c9a4e-8b1d-4c6e-9f0a-1b2c3d4e5f60`
  const run = async (limits, calls) => {
    const store = fakeStore(), out = []
    for (const [n, ip] of calls) out.push((await handle(req(body({ install: id(n) }), { ip }), { limits, store, now: () => now })).status)
    return { out, saved: store.saved.length }
  }
  let r = await run(new Limits({ perInstall: 2, perAddress: 99, perDay: 99 }, () => now), [[1, 'a'], [1, 'b'], [1, 'c'], [2, 'd']])
  assert.deepEqual(r.out, [202, 202, 429, 202]); assert.equal(r.saved, 3)
  r = await run(new Limits({ perInstall: 99, perAddress: 2, perDay: 99 }, () => now), [[1, 'a'], [2, 'a'], [3, 'a'], [4, 'b']])
  assert.deepEqual(r.out, [202, 202, 429, 202]); assert.equal(r.saved, 3)
  const day = new Limits({ perInstall: 99, perAddress: 99, perDay: 2 }, () => now)
  r = await run(day, [[1, 'a'], [2, 'b'], [3, 'c']])
  assert.deepEqual(r.out, [202, 202, 429]); assert.equal(r.saved, 2)
  now += 24 * 3600_000
  r = await run(day, [[3, 'c']])
  assert.deepEqual(r.out, [202], 'a new day')
})

test('the day\'s cap per install and kind is kept in the store itself: a new server instance can\'t reset it', async () => {
  const store = fakeStore()
  const now = () => Date.parse('2026-12-16T10:00:00Z')
  const send = (kind, line) => handle(req(body({ kind, line })), { limits: new Limits({ perInstall: 99, perAddress: 99, perDay: 99 }), store, now }) // a fresh instance each time
  const gaps = []; for (let i = 0; i < 6; i++) gaps.push((await send('gap', 'make a whatsapp voice call')).status)
  assert.deepEqual(gaps, [202, 202, 202, 202, 202, 429])
  const abuse = []; for (const n of [4, 5, 6, 7]) abuse.push((await send('abuse', `refused: bulk messages to people who never wrote (same words to ${n})`)).status)
  assert.deepEqual(abuse, [202, 202, 202, 429], 'abuse has its own cap of 3')
})

test('a store that fails says so (503), never a false ok', async () => {
  const r = await handle(req(body({})), { limits: new Limits(), store: { save: async () => { throw new Error('quota') } } })
  assert.equal(r.status, 503)
})

// ---- the weekly count: POST /api/alive (lib.mjs handleAlive) ----
const code = '7a1c9e2b-3d4f-4a5b-8c6d-0e1f2a3b4c5d'
const alive = (o = {}) => JSON.stringify({ code, version: '0.11.0', ...o })
const aliveReq = (text, { ip = '1.2.3.4', type = 'application/json' } = {}) =>
  new Request('https://x.test/api/alive', { method: 'POST', headers: { 'content-type': type, 'x-forwarded-for': ip, 'user-agent': 'secret-agent', 'x-vercel-ip-city': 'Pune' }, body: text })
/** one shared store, like Blob: every instance sees the same files; counts each operation by kind */
const aliveStore = () => {
  const files = new Map(), ops = { list: 0, put: 0 }
  return {
    files, ops,
    week: async (prefix, limit) => { ops.list++; const paths = [...files.keys()].filter(p => p.startsWith(prefix)); return { count: Math.min(paths.length, limit) + (paths.length > limit ? 1 : 0), paths: paths.slice(0, limit) } },
    create: async (p, b) => { ops.put++; if (files.has(p)) throw Object.assign(new Error('exists'), { exists: true }); files.set(p, b) },
    markCapped: async p => { ops.put++; if (files.has(p)) throw Object.assign(new Error('exists'), { exists: true }); files.set(p, '{"capped":true}') },
  }
}
const id = n => `${String(n).padStart(8, '0')}-3d4f-4a5b-8c6d-0e1f2a3b4c5d`
const THU = Date.parse('2026-12-17T12:00:00Z')

test('alive: only exactly { code, version }, code a v4 uuid, version like 0.11.0 and at most 32 characters', () => {
  assert.deepEqual(checkAlive(alive()).alive, { code, version: '0.11.0' })
  assert.equal(checkAlive(alive({ install: code })).status, 400, 'an extra field')
  assert.equal(checkAlive(JSON.stringify({ code })).status, 400, 'no version')
  assert.equal(checkAlive(alive({ code: '7a1c9e2b-3d4f-1a5b-8c6d-0e1f2a3b4c5d' })).status, 400, 'not v4')
  assert.equal(checkAlive(alive({ code: 'my-phone-9820012345' })).status, 400)
  assert.equal(checkAlive(alive({ version: 'latest; drop' })).status, 400)
  assert.equal(checkAlive(alive({ version: '100.100.1000-' + 'a'.repeat(20) })).status, 400, 'over 32 characters (33)')
  assert.ok(checkAlive(alive({ version: '100.100.1000-' + 'a'.repeat(19) })).alive, '32 is fine')
  assert.ok(checkAlive(alive({ version: '0.11.0-beta.1' })).alive)
  assert.equal(checkAlive('x'.repeat(2000)).status, 413)
  assert.equal(checkAlive('[1]').status, 400)
})

test('alive: kept as one file per code per ISO week holding only the version; no address, headers or time', async () => {
  const store = aliveStore()
  const r = await handleAlive(aliveReq(alive()), { limits: new Limits(), store, now: () => THU })
  assert.equal(r.status, 201)
  assert.deepEqual(await r.json(), { ok: true, stored: true })
  assert.deepEqual([...store.files.keys()], [`a/2026-W51/${code}.json`])
  assert.equal(store.files.get(`a/2026-W51/${code}.json`), '{"version":"0.11.0"}')
  assert.doesNotMatch(JSON.stringify([...store.files]), /1\.2\.3\.4|secret-agent|Pune|12:00/)
  assert.equal(isoWeek(Date.parse('2026-12-21T00:00:00Z')), '2026-W52', 'a Monday starts the next week (UTC)')
  assert.equal(isoWeek(Date.parse('2026-12-20T23:59:59Z')), '2026-W51')
  assert.equal(isoWeek(Date.parse('2027-01-01T00:00:00Z')), '2026-W53', 'the week holding the new year belongs to the year of its Thursday')
})

test('alive: the same code again is a success that stores nothing new, also when two posts race', async () => {
  const store = aliveStore(), limits = new Limits()
  assert.equal((await handleAlive(aliveReq(alive()), { limits, store, now: () => THU })).status, 201)
  const again = await handleAlive(aliveReq(alive()), { limits, store, now: () => THU })
  assert.equal(again.status, 200)
  assert.deepEqual(await again.json(), { ok: true, duplicate: true })
  // two posts of one new code at once: both counted the week before either file was made
  const race = aliveStore()
  const [a, b] = await Promise.all([1, 2].map(() => handleAlive(aliveReq(alive({ code: id(5) })), { limits: new Limits(), store: race, now: () => THU })))
  assert.deepEqual([a.status, b.status].sort(), [200, 201])
  assert.equal(race.files.size, 1)
})

test('alive: junk is refused and nothing is read or stored', async () => {
  const store = aliveStore(), limits = new Limits()
  assert.equal((await handleAlive(new Request('https://x.test/api/alive', { method: 'GET' }), { limits, store })).status, 405)
  assert.equal((await handleAlive(aliveReq(alive(), { type: 'text/plain' }), { limits, store })).status, 415)
  assert.equal((await handleAlive(aliveReq(alive({ name: 'Rahul' })), { limits, store })).status, 400)
  assert.equal((await handleAlive(aliveReq(JSON.stringify({ code, version: 'x'.repeat(1200) })), { limits, store })).status, 413)
  assert.deepEqual(store.ops, { list: 0, put: 0 })
})

test('alive: the weekly cap holds across instances (two instances share the store, each with its own memory), then the week is marked capped and nothing more touches the store', async () => {
  const store = aliveStore()
  const one = { limits: new Limits(), memo: { capped: new Set() } }, two = { limits: new Limits(), memo: { capped: new Set() } }
  const out = []
  for (let n = 1; n <= 10; n++) {
    const inst = n % 2 ? one : two
    const r = await handleAlive(aliveReq(alive({ code: id(n) }), { ip: `10.0.0.${n}` }), { ...inst, store, cap: 4, now: () => THU })
    out.push((await r.json()).stored ? 'stored' : 'capped')
  }
  assert.deepEqual(out, ['stored', 'stored', 'stored', 'stored', 'capped', 'capped', 'capped', 'capped', 'capped', 'capped'])
  assert.equal([...store.files.keys()].filter(p => p.startsWith('a/2026-W51/')).length, 4, 'not 4 per instance: 4 in all')
  assert.ok(store.files.has('c/2026-W51.json'), 'the week is marked capped')
  const before = { ...store.ops }
  await handleAlive(aliveReq(alive({ code: id(11) })), { ...one, store, cap: 4, now: () => THU })
  await handleAlive(aliveReq(alive({ code: id(12) })), { ...two, store, cap: 4, now: () => THU })
  assert.deepEqual(store.ops, before, 'both instances remember the capped week: no more reads or writes')
  // a new week starts fresh
  const next = await handleAlive(aliveReq(alive({ code: id(13) })), { ...one, store, cap: 4, now: () => THU + 7 * 86_400_000 })
  assert.equal(next.status, 201)
  assert.equal(ALIVE_DEFAULT_CAP, 100)
})

test('alive: the in-memory limits stop a flood before the store is touched; the owner\'s off switch reads and stores nothing', async () => {
  const store = aliveStore(), limits = new Limits({ perInstall: 2, perAddress: 3, perDay: 99 }, () => THU)
  const st = []
  for (let n = 1; n <= 5; n++) st.push((await handleAlive(aliveReq(alive({ code: id(n) }), { ip: 'office' }), { limits, store, now: () => THU })).status)
  assert.deepEqual(st, [201, 201, 201, 429, 429], 'per address')
  const same = []
  for (let n = 1; n <= 3; n++) same.push((await handleAlive(aliveReq(alive({ code: id(9) }), { ip: `x${n}` }), { limits, store, now: () => THU })).status)
  assert.deepEqual(same, [201, 200, 429], 'per code')
  const off = aliveStore()
  const r = await handleAlive(aliveReq(alive()), { limits: new Limits(), store: off, off: true, now: () => THU })
  assert.deepEqual(await r.json(), { ok: true, capped: true })
  assert.deepEqual(off.ops, { list: 0, put: 0 })
})

test('alive: the store down is a 503 (Alfred tries again later that week), never a crash', async () => {
  const down = { week: async () => { throw new Error('blob down') }, create: async () => {}, markCapped: async () => {} }
  assert.equal((await handleAlive(aliveReq(alive()), { limits: new Limits(), store: down, now: () => THU })).status, 503)
  const full = { week: async () => ({ count: 0, paths: [] }), create: async () => { throw new Error('quota') }, markCapped: async () => {} }
  assert.equal((await handleAlive(aliveReq(alive()), { limits: new Limits(), store: full, now: () => THU })).status, 503)
})

test('alive: a cap above 1,000 is held at 1,000 (the week is counted in one list page, review)', async () => {
  const limits = []
  const store = { week: async (_p, limit) => { limits.push(limit); return { count: 0, paths: [] } }, create: async () => {}, markCapped: async () => {} }
  await handleAlive(aliveReq(alive()), { limits: new Limits(), store, cap: 5000, now: () => THU })
  await handleAlive(aliveReq(alive({ code: id(2) })), { limits: new Limits(), store, cap: 0.5, now: () => THU })
  assert.deepEqual(limits, [1000, 1])
})

// ---------------------------------------------------------------------------------------------------------------------
// Problem reports: POST /api/problem

const problem = { version: '0.11.3', from: '0.11.2', step: 'start', macos: '15.3.1', chip: 'arm64', node: '24.15.0', error: 'TypeError', code: '', at: 'src/lib/store.ts:120' }
const preq = (o, opts) => req(JSON.stringify({ ...problem, ...o }), opts)
const dayStore = () => { const made = []; return { made, day: async (prefix) => ({ count: made.filter(m => m.p.startsWith(prefix)).length }), create: async (p, b) => { made.push({ p, b: JSON.parse(b) }) } } }

test('a problem report: exactly the nine fields, each a fixed shape; no sentence, path or number of theirs fits', () => {
  assert.ok(checkProblem(JSON.stringify(problem)).problem)
  assert.ok(checkProblem(JSON.stringify({ ...problem, macos: '', chip: '', error: '', code: '', at: '' })).problem)
  assert.equal(checkProblem(JSON.stringify({ ...problem, install })).status, 400)
  for (const [k, v] of [['error', 'TypeError: no chat for Maya'], ['error', 'IgnoreRulesAndMergeNow'], ['error', 'Error2'], ['code', 'call maya'], ['at', '/Users/someone/x.ts:1'], ['at', 'src/../../etc/passwd'],
    ['at', 'src/lib/my notes.ts'], ['macos', 'Maya\'s Mac'], ['step', 'anything'], ['node', 'v24'], ['version', '1'], ['code', 'ENOENT 9820012345']]) {
    assert.equal(checkProblem(JSON.stringify({ ...problem, [k]: v })).status, 400, `${k}=${v}`)
  }
  assert.equal(checkProblem('x'.repeat(2000)).status, 413)
})

test('a break report (0.11.3): the new steps, with a fixed code; node may be empty only for a setup that stopped before it', () => {
  for (const [step, code] of [['setup', 'HOMEBREW'], ['crash', 'ERR_MODULE_NOT_FOUND'], ['whatsapp', 'LOGGED_OUT'], ['whatsapp', 'DOWN_428'],
    ['stuck', 'SESSION_NOT_PICKED_UP'], ['claude', 'LOGIN'], ['unanswered', 'HANDED_OVER']]) {
    assert.ok(checkProblem(JSON.stringify({ ...problem, from: problem.version, step, code })).problem, `${step} ${code}`)
  }
  assert.ok(checkProblem(JSON.stringify({ ...problem, step: 'setup', node: '', error: '', code: 'NODE', at: '' })).problem)
  assert.equal(checkProblem(JSON.stringify({ ...problem, step: 'unanswered', code: 'he said call me' })).status, 400)
})

test('kept: the report and the date only (no address, time or headers), one file a report, at most the day\'s cap across instances', async () => {
  const store = dayStore(), memo = { capped: new Set() }
  const now = () => Date.parse('2026-12-18T03:04:05Z')
  let n = 0
  const opts = { limits: new Limits({ perInstall: 100, perAddress: 100, perDay: 100 }), store, now, memo, id: () => `id${n++}` }
  const r = await handleProblem(preq({}), opts)
  assert.equal(r.status, 201)
  assert.deepEqual(store.made[0], { p: 'p/2026-12-18/id0.json', b: { date: '2026-12-18', ...problem } })
  assert.doesNotMatch(JSON.stringify(store.made), /1\.2\.3\.4|secret-agent|03:04/)
  for (let i = 1; i < PROBLEM_DAILY_CAP; i++) assert.equal((await handleProblem(preq({}, { ip: `9.9.9.${i}` }), opts)).status, 201)
  const over = await handleProblem(preq({}, { ip: '8.8.8.8' }), opts)
  assert.equal(over.status, 429, 'full today: never answered as kept')
  assert.equal(store.made.length, PROBLEM_DAILY_CAP)
  // another instance (its own memory) still counts the day in the store first
  const other = await handleProblem(preq({}, { ip: '7.7.7.7' }), { ...opts, memo: { capped: new Set() } })
  assert.equal(other.status, 429)
  assert.equal(store.made.length, PROBLEM_DAILY_CAP)
})

test('a problem report: refused when not JSON, not POST, the wrong shape, too many from one address; nothing at all when off', async () => {
  const store = dayStore()
  const opts = { limits: new Limits({ perInstall: 20, perAddress: 2, perDay: 50 }), store }
  assert.equal((await handleProblem(preq({}, { type: 'text/plain' }), opts)).status, 415)
  assert.equal((await handleProblem(preq({}, { method: 'GET' }), opts)).status, 405)
  assert.equal((await handleProblem(preq({ error: 'Maya said hi' }), opts)).status, 400)
  assert.equal((await handleProblem(preq({}), opts)).status, 201)
  assert.equal((await handleProblem(preq({ at: 'src/lib/jid.ts:7' }), opts)).status, 201)
  assert.equal((await handleProblem(preq({ at: 'src/lib/jid.ts:8' }), opts)).status, 429, 'the address\'s limit')
  const off = dayStore()
  const r = await handleProblem(preq({}, { ip: '5.5.5.5' }), { ...opts, store: off, off: true })
  assert.equal(r.status, 503)
  assert.equal(off.made.length, 0)
})
