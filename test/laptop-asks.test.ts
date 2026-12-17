// Laptop asks stay off WhatsApp (the owner's words, 16 Dec 2026: "you should not ping me here about my laptop asks
// unless i say i am on my phone and tell me, and every 3 hours ask me should i continue sending or no? and i can also
// say yea send me for the next 2 days etc." / "This should be default Alfred behavior for everyone"). A stand-in
// WhatsApp; nothing real is read or sent.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ASK_EVERY_MS, DEFAULT_WINDOW_MS, FIRST_ASK_AFTER_MS, LAPTOP_TAG, LaptopAsks, askAnswer, durationIn, laptopWords, quietHours } from '../src/lib/laptop-asks.ts'
import { selfMsg, startBridge, tmp, until } from './helpers.ts'

const H = 3600_000, D = 24 * H
/** today at hh:mm on this Mac's clock (the stories about the 3-hourly ask run on a daytime clock, whatever the hour) */
const at = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime() }

test('his words: "I\'m on my phone" opens 3 hours, "send me laptop updates for 2 days" opens 2 days, "stop sending laptop updates" closes; other chat stays chat', () => {
  const now = Date.parse('2026-12-16T10:00:00+05:30')
  assert.deepEqual(laptopWords("I'm on my phone", now), { do: 'open', ms: DEFAULT_WINDOW_MS })
  assert.deepEqual(laptopWords('im on my phone for the next 5 hours', now), { do: 'open', ms: 5 * H })
  assert.deepEqual(laptopWords('send me laptop updates for 2 days', now), { do: 'open', ms: 2 * D })
  assert.deepEqual(laptopWords('Send me my laptop asks here', now), { do: 'open', ms: DEFAULT_WINDOW_MS })
  assert.deepEqual(laptopWords('stop sending laptop updates', now), { do: 'close' })
  assert.deepEqual(laptopWords("I'm back at my laptop", now), { do: 'close' })
  for (const t of ['tell Sam I am on my phone', 'what are my agents doing?', 'send Ana the laptop photos', 'yes',
    "I'm on my phone, can you check if Lena replied?", "I'm at my desk, what's pending?"]) assert.equal(laptopWords(t, now), null, t)
  assert.equal(durationIn('for a week', now), 7 * D)
  assert.equal(durationIn('for half an hour', now), 30 * 60_000)
})

test('his answer to the ask: "yea send me for the next 2 days" opens 2 days, "yes" opens 3 hours, "not now" keeps them on the Mac', () => {
  const now = Date.now()
  assert.deepEqual(askAnswer('yea send me for the next 2 days', now), { do: 'open', ms: 2 * D })
  assert.deepEqual(askAnswer('Yes', now), { do: 'open', ms: DEFAULT_WINDOW_MS })
  assert.deepEqual(askAnswer('send them', now), { do: 'open', ms: DEFAULT_WINDOW_MS })
  assert.deepEqual(askAnswer('not now', now), { do: 'no' })
  assert.deepEqual(askAnswer('no', now), { do: 'no' })
  // a message that only starts like an answer is not one: it goes to the session whole
  for (const t of ['what is the weather', 'send Sam happy birthday', "ok what's on my calendar", 'later today remind me to call Lena', 'yes and also book the table'])
    assert.equal(askAnswer(t, now), null, t)
})

test('held lines: closed by default, the ask at most every 3 hours and only while something waits, kept across a restart', () => {
  const dir = tmp()
  let now = at(9, 0) // a daytime clock on this Mac: the asks below fall between 9:15 am and 3:15 pm
  const l = new LaptopAsks(dir, () => now)
  assert.equal(l.isOpen(), false, 'closed by default')
  assert.equal(l.dueAsk(), null, 'nothing waiting: no ask')
  l.hold('✋ web-fixes (web) is waiting for you.')
  assert.equal(l.dueAsk(), null, 'not in the first minutes: he may be at the Mac')
  now += FIRST_ASK_AFTER_MS
  assert.match(l.dueAsk()!, /1 update from the agents on your laptop is waiting/)
  l.asked()
  now += ASK_EVERY_MS - 60_000
  l.hold('✅ api is done.')
  assert.equal(l.dueAsk(), null, 'once in 3 hours')
  now += 60_000
  assert.match(new LaptopAsks(dir, () => now).dueAsk()!, /2 updates/, 'kept on disk')
  l.asked()
  now += ASK_EVERY_MS + 1
  assert.equal(l.dueAsk(), null, 'after a "no", nothing new: no ask again')
  l.hold('✋ docs (site) is waiting for you.')
  assert.match(l.dueAsk()!, /3 updates/, 'a new one brings it back')
  l.open(2 * D)
  assert.equal(l.dueAsk(), null, 'no ask while the window is open')
  const p = l.peek()!
  assert.match(p.text, /From your laptop while you were away:\n• ✋ web-fixes \(web\) is waiting for you\.\n• ✅ api is done\./)
  assert.equal(l.count(), 3, 'kept until it went')
  l.hold('✅ late one')
  l.done(p.n, p.dropped)
  assert.equal(l.count(), 1, 'what came meanwhile stays')
  now += 2 * D + 1
  assert.equal(l.isOpen(), false, 'the window ends by itself')
})

test('bridge: an agent\'s A2A line is held, not sent; the ask goes out once; his "yea send me for the next 2 days" sends what waited and opens the window', async () => {
  let now = at(12, 0) // a daytime clock: this story must pass whatever the hour it runs
  const b = await startBridge({ now: () => now, deps: { agentTickMs: 0, a2aPollMs: 0, a2aLinesMs: 0, laptopTickMs: 0 } })
  try {
    const before = b.sock.toSelf().length
    b.bridge.a2aLines.add('Builder', '🤖 Over A2A, a program calling itself “Builder” says: “the nightly build failed”')
    assert.deepEqual(await b.bridge.flushA2ALines(), [], 'nothing reaches WhatsApp')
    assert.equal(b.bridge.laptop.count(), 1, 'held on the Mac')
    assert.equal(await b.bridge.laptopTick(), null, 'no ask in the first minutes')
    now += FIRST_ASK_AFTER_MS + 1000
    b.bridge.store.setMeta('asked_at', String(now))
    assert.equal(await b.bridge.laptopTick(), null, 'never on top of a question the session left him')
    b.bridge.store.setMeta('asked_at', '0')
    const ask = await b.bridge.laptopTick()
    assert.match(ask!, /1 update from the agents on your laptop is waiting/)
    assert.equal(b.bridge.store.getMeta('last_self_tag'), LAPTOP_TAG)
    assert.equal(await b.bridge.laptopTick(), null, 'asked once')
    assert.equal(b.sock.toSelf().length, before + 1)
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('L1', 'yea send me for the next 2 days', { ts: Math.floor(now / 1000) + 5 })] })
    await until(() => b.sock.toSelf().some(s => /laptop updates come here until/.test(s.content.text)))
    const texts = b.sock.toSelf().map(s => s.content.text as string)
    assert.ok(texts.some(t => /From your laptop while you were away:\n• Over A2A, a program calling itself “Builder” says: “the nightly build failed”/.test(t)), 'what waited is sent')
    assert.ok(b.bridge.laptop.isOpen())
    assert.ok(Math.abs(b.bridge.laptop.until()! - (now + 2 * D)) < 60_000)
    // with the window open, a new line goes as before
    b.bridge.a2aLines.add('Scout', '🤖 Over A2A, a program calling itself “Scout” says: “done”')
    assert.equal((await b.bridge.flushA2ALines()).length, 1)
    // and "stop sending laptop updates" closes it
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('L2', 'stop sending laptop updates', { ts: Math.floor(now / 1000) + 10 })] })
    await until(() => !b.bridge.laptop.isOpen())
    assert.equal(b.bridge.laptop.isOpen(), false)
  } finally { await b.bridge.stop() }
})

test('bridge: the session\'s laptop_asks opens the window only on his own message', async () => {
  const b = await startBridge({ deps: { agentTickMs: 0, a2aPollMs: 0, a2aLinesMs: 0, laptopTickMs: 0 } })
  try {
    const r = await b.http('POST', '/laptop', { action: 'open', hours: 5, message_id: 'not-his' })
    assert.equal(r.status, 403)
    assert.equal(b.bridge.laptop.isOpen(), false)
    const st = await b.http('POST', '/laptop', { action: 'status' })
    assert.match(st.body.text, /stay off WhatsApp \(the default\)/)
  } finally { await b.bridge.stop() }
})

test('no bridge ask at night (the owner\'s assistant asked at 2:12 and 5:12 am, 17 Dec 2026): 22:00 to 08:00 it waits, then goes at 08:00', () => {
  assert.ok(quietHours(at(2, 12)) && quietHours(at(5, 12)) && quietHours(at(22, 0)) && quietHours(at(7, 59)))
  assert.ok(!quietHours(at(8, 0)) && !quietHours(at(12, 0)) && !quietHours(at(21, 59)))
  let now = at(1, 0)
  const l = new LaptopAsks(null, () => now)
  l.hold('✋ web-fixes (web) is waiting for you.')
  for (const [h, m] of [[2, 12], [5, 12], [7, 59]] as const) { now = at(h, m); assert.equal(l.dueAsk(), null, `nothing at ${h}:${m}`) }
  assert.equal(l.count(), 1, 'the line stays held')
  now = at(8, 0)
  assert.match(l.dueAsk()!, /1 update from the agents on your laptop is waiting/)
  // an evening line: asked before 22:00, waits from 22:00
  now = at(20, 30)
  const e = new LaptopAsks(null, () => now)
  e.hold('✅ api is done.')
  now = at(21, 59)
  assert.match(e.dueAsk()!, /1 update/)
  now = at(22, 0)
  assert.equal(e.dueAsk(), null)
})

test('bridge, at night: no ask all night, the first check after 08:00 asks; their own "I\'m on my phone" opens the window at any hour and what waited goes', async () => {
  let now = at(1, 30)
  const b = await startBridge({ now: () => now, deps: { agentTickMs: 0, a2aPollMs: 0, a2aLinesMs: 0, laptopTickMs: 0 } })
  try {
    b.bridge.a2aLines.add('Builder', '🤖 Over A2A, a program calling itself “Builder” says: “the nightly build failed”')
    assert.deepEqual(await b.bridge.flushA2ALines(), [], 'held on the Mac')
    const before = b.sock.toSelf().length
    for (const [h, m] of [[2, 12], [5, 12], [7, 59]] as const) { now = at(h, m); assert.equal(await b.bridge.laptopTick(), null, `no ask at ${h}:${m}`) }
    assert.equal(b.sock.toSelf().length, before, 'nothing on WhatsApp all night')
    assert.equal(b.bridge.laptop.count(), 1, 'still held')
    now = at(8, 0)
    assert.match((await b.bridge.laptopTick())!, /1 update from the agents on your laptop is waiting/, 'the first check after 8:00 asks')
    // a held line again, and at night their own words still open it
    b.bridge.a2aLines.add('Scout', '🤖 Over A2A, a program calling itself “Scout” says: “done”')
    await b.bridge.flushA2ALines()
    now = at(23, 30)
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('N1', "I'm on my phone", { ts: Math.floor(now / 1000) })] })
    await until(() => b.bridge.laptop.isOpen())
    assert.ok(b.bridge.laptop.isOpen(), 'a window they open themselves works at 23:30')
    await until(() => b.sock.toSelf().some(s => /From your laptop while you were away/.test(s.content.text)))
    assert.ok(b.sock.toSelf().some(s => /From your laptop while you were away:[^]*Scout/.test(s.content.text)), 'what waited is sent')
  } finally { await b.bridge.stop() }
})
