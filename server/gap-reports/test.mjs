// node --test test.mjs (not part of Alfred's own tests: those run on people's Macs at every update, and this folder is
// not in the package)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Limits, checkReport, handle, lineProblem } from './lib.mjs'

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
