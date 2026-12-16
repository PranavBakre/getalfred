// No answer for too long (16 Dec 2026): a question at 3:00 pm, nothing until "Update?" at 7:21 pm, then
// "WhatsApp kept dropping my replies". The bridge now notices a message left unanswered and acts; replies written
// while WhatsApp is down are kept and sent once it is back; the channel waits out a bridge restart.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { AGAIN_MS, MAX_LINES, NO_ANSWER_MS, decideNoAnswer, nudgeNote, stillWorkingLine } from '../src/lib/no-answer.ts'
import { whileUnreachable } from '../src/channel.ts'
import { selfMsg, startBridge, tick, until } from './helpers.ts'

const MIN = 60_000

test('rule: working, nothing said for 10 min -> one line; again after 30 quiet min; at most 3', () => {
  const t0 = 1_000_000_000
  const target = { id: 'A', at: t0 }
  let st = null as any
  const at = (ms: number, working: boolean | null, lastTalkAt: number | null = null) => {
    const r = decideNoAnswer({ now: t0 + ms, target, lastTalkAt, working, prev: st })
    st = r.state
    return r.action.do
  }
  assert.equal(at(9 * MIN, true), 'none', 'too early')
  assert.equal(at(10 * MIN, true), 'line')
  assert.equal(at(11 * MIN, true), 'none')
  assert.equal(at(10 * MIN + AGAIN_MS - 1, true), 'none')
  assert.equal(at(10 * MIN + AGAIN_MS, true), 'line')
  assert.equal(at(10 * MIN + 2 * AGAIN_MS, true), 'line')
  assert.equal(st.lines, MAX_LINES)
  assert.equal(at(10 * MIN + 3 * AGAIN_MS, true), 'none', 'never nags past three')
})

test('rule: an "on it" from the talker resets the quiet clock; unknown session state does nothing', () => {
  const t0 = 1_000_000_000
  const target = { id: 'A', at: t0 }
  assert.equal(decideNoAnswer({ now: t0 + 12 * MIN, target, lastTalkAt: t0 + 5 * MIN, working: true, prev: null }).action.do, 'none')
  assert.equal(decideNoAnswer({ now: t0 + 16 * MIN, target, lastTalkAt: t0 + 5 * MIN, working: true, prev: null }).action.do, 'line')
  assert.equal(decideNoAnswer({ now: t0 + 60 * MIN, target, lastTalkAt: null, working: null, prev: null }).action.do, 'none')
  assert.equal(decideNoAnswer({ now: t0 + 7 * 3600_000, target, lastTalkAt: null, working: true, prev: null }).action.do, 'none', 'too old')
})

test('rule: idle and unanswered -> one note to the session, once per message; a new message starts over', () => {
  const t0 = 1_000_000_000
  let r = decideNoAnswer({ now: t0 + NO_ANSWER_MS, target: { id: 'A', at: t0 }, lastTalkAt: null, working: false, prev: null })
  assert.equal(r.action.do, 'nudge')
  r = decideNoAnswer({ now: t0 + 2 * NO_ANSWER_MS, target: { id: 'A', at: t0 }, lastTalkAt: null, working: false, prev: r.state })
  assert.equal(r.action.do, 'none')
  r = decideNoAnswer({ now: t0 + 4 * NO_ANSWER_MS, target: { id: 'B', at: t0 + 2 * NO_ANSWER_MS }, lastTalkAt: null, working: false, prev: r.state })
  assert.equal(r.action.do, 'nudge')
})

test('words: the line promises nothing it cannot keep; the note sends the session to the reply tool', () => {
  assert.match(stillWorkingLine(12 * MIN), /12 min ago/)
  assert.match(stillWorkingLine(4 * 3600_000), /4 hours ago/)
  const n = nudgeNote(15 * MIN, 'iphone   price?')
  assert.match(n, /"iphone price\?"/)
  assert.match(n, /reply tool/)
  assert.match(n, /needs no answer, do nothing/)
})

test('bridge: his message unanswered for 10 min while a job runs gets one "still working" line; a reply stops it', async () => {
  let now = Date.now()
  const { bridge, sock, http } = await startBridge({ now: () => now })
  try {
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('Q1', 'price of the new phone?')] })
    await until(() => (bridge as any).store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind='message'").get().n === 1)
    await http('POST', '/jobs', { action: 'start', title: 'phone prices' })
    const before = sock.sent.length
    now += 9 * MIN
    await (bridge as any).boardTick()
    assert.equal(sock.sent.length, before, 'nothing before 10 minutes')
    now += 2 * MIN
    await (bridge as any).boardTick()
    const lines = sock.sent.slice(before).map(s => String(s.content.text ?? ''))
    assert.equal(lines.length, 1)
    assert.match(lines[0]!, /Still working on your message/)
    now += MIN
    await (bridge as any).boardTick()
    assert.equal(sock.sent.length, before + 1, 'once, not every minute')
    // the session answers: nothing more, however long the job runs
    await http('POST', '/self/send', { text: 'Cheapest is 2,39,609.' })
    const after = sock.sent.length
    now += 2 * AGAIN_MS
    await (bridge as any).boardTick()
    assert.ok(!sock.sent.slice(after).some(s => /Still working on your message/.test(String(s.content.text))))
  } finally { await bridge.stop() }
})

test('bridge: an idle session that left his message unanswered gets one bridge note, never him', async () => {
  let now = Date.now()
  const { bridge, sock, http } = await startBridge({ now: () => now })
  try {
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('Q2', 'price of the new phone?')] })
    await until(() => (bridge as any).store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind='message'").get().n === 1)
    const before = sock.sent.length
    now += 11 * MIN
    await (bridge as any).boardTick()
    await (bridge as any).boardTick()
    const ev = (await http('GET', '/events?after=0&wait=0')).body.events
    const notes = ev.filter((e: any) => e.kind === 'bridge_note')
    assert.equal(notes.length, 1)
    assert.match(notes[0].payload.summary, /no answer on WhatsApp/)
    assert.ok(!sock.sent.slice(before).some(s => /Still working/.test(String(s.content.text ?? ''))), 'he gets no line while nothing works on it')
  } finally { await bridge.stop() }
})

test('bridge: a reply written while WhatsApp reconnects is kept and goes once it is back', async () => {
  const { bridge, sock, http } = await startBridge()
  try {
    ;(bridge as any).status = 'reconnecting'
    const r = await http('POST', '/self/send', { text: 'Here are the prices.' })
    assert.equal(r.status, 200)
    assert.match(r.body.note, /kept and goes to him by itself/)
    assert.ok(!sock.sent.some(s => s.content.text?.includes('Here are the prices.')))
    sock.emit('connection.update', { connection: 'open' })
    await until(() => sock.sent.some(s => s.content.text?.includes('Here are the prices.')))
    assert.equal(sock.sent.filter(s => s.content.text?.includes('Here are the prices.')).length, 1)
    await tick(50)
    assert.equal((bridge as any).keptReplies().length, 0)
  } finally { await bridge.stop() }
})

test('bridge: a reply WhatsApp does not confirm in time is not an error the session gives up on', async () => {
  const { bridge, sock, http } = await startBridge()
  try {
    ;(bridge as any).sendTimeoutMs = 50
    sock.delayMs = 300
    const r = await http('POST', '/self/send', { text: 'slow one' })
    assert.equal(r.status, 200)
    assert.match(r.body.note, /may still arrive. Do not send it again/)
    await tick(400)
  } finally { await bridge.stop() }
})

test('channel: a reply waits out a bridge restart (connection refused) and goes once it answers', async () => {
  // a port with nobody on it for the first tries, then a server
  const probe = createServer()
  await new Promise<void>(r => probe.listen(0, '127.0.0.1', () => r()))
  const port = (probe.address() as any).port
  await new Promise<void>(r => probe.close(() => r()))
  let calls = 0
  const post = async () => { calls++; const res = await fetch(`http://127.0.0.1:${port}/x`, { method: 'POST' }); return res.status }
  const server = createServer((_q, s) => { s.writeHead(200); s.end('{}') })
  setTimeout(() => server.listen(port, '127.0.0.1'), 120)
  try {
    assert.equal(await whileUnreachable(post, { everyMs: 40, maxMs: 3000 }), 200)
    assert.ok(calls >= 2)
  } finally { server.close() }
  // any other failure goes straight back
  let n = 0
  await assert.rejects(whileUnreachable(async () => { n++; throw new Error('bridge 500') }, { everyMs: 10, maxMs: 1000 }), /bridge 500/)
  assert.equal(n, 1)
})

test('rule: after the note to the session, no lines for that message, even while later work runs', () => {
  const t0 = 1_000_000_000
  const target = { id: 'A', at: t0 }
  const n = decideNoAnswer({ now: t0 + NO_ANSWER_MS, target, lastTalkAt: null, working: false, prev: null })
  assert.equal(n.action.do, 'nudge')
  const l = decideNoAnswer({ now: t0 + 3 * NO_ANSWER_MS, target, lastTalkAt: null, working: true, prev: n.state })
  assert.equal(l.action.do, 'none', '"ok thanks", then an hourly task turn: no "still working"')
})

test('bridge: a job started before his message is not work on it; a bridge question waiting for him blocks the line', async () => {
  let now = Date.now()
  const { bridge, sock, http } = await startBridge({ now: () => now })
  try {
    await http('POST', '/jobs', { action: 'start', title: 'older work' })
    now += 5 * MIN
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('Q3', 'ok thanks')] })
    await until(() => (bridge as any).store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind='message'").get().n === 1)
    const before = sock.sent.length
    // an email check (a bridge question) is the last thing he got: nothing at all
    ;(bridge as any).store.setMeta('last_self_tag', 'email:abc')
    now += 11 * MIN
    await (bridge as any).boardTick()
    assert.equal(sock.sent.length, before)
    assert.equal((await http('GET', '/events?after=0&wait=0')).body.events.filter((e: any) => e.kind === 'bridge_note').length, 0)
    // the question is gone: the older job does not count as working on it, so the idle session gets the note, he gets no line
    ;(bridge as any).store.setMeta('last_self_tag', 'msg')
    await (bridge as any).boardTick()
    assert.ok(!sock.sent.slice(before).some(s => /Still working/.test(String(s.content.text ?? ''))))
    assert.equal((await http('GET', '/events?after=0&wait=0')).body.events.filter((e: any) => e.kind === 'bridge_note').length, 1)
  } finally { await bridge.stop() }
})

test('bridge: a kept reply that WhatsApp does not confirm is never sent twice; the session is told', async () => {
  const { bridge, sock, http } = await startBridge()
  try {
    ;(bridge as any).status = 'reconnecting'
    await http('POST', '/self/send', { text: 'Kept one.' })
    ;(bridge as any).sendTimeoutMs = 40
    sock.delayMs = 200
    sock.emit('connection.update', { connection: 'open' })
    await until(() => (bridge as any).keptReplies().length === 0)
    sock.delayMs = 0
    await (bridge as any).boardTick()
    await tick(300)
    assert.equal(sock.sent.filter(s => s.content.text?.includes('Kept one.')).length, 1, 'the late one landed; no second copy')
    const notes = (await http('GET', '/events?after=0&wait=0')).body.events.filter((e: any) => e.kind === 'bridge_note')
    assert.ok(notes.some((e: any) => /may not have reached him/.test(e.payload.summary)))
  } finally { await bridge.stop() }
})

test('bridge: a reply with files while WhatsApp is down is refused whole, nothing kept (no double text on a retry)', async () => {
  const { bridge, http } = await startBridge()
  try {
    ;(bridge as any).status = 'reconnecting'
    const r = await http('POST', '/self/send', { text: 'with a file', withFiles: true })
    assert.equal(r.status, 503)
    assert.equal((bridge as any).keptReplies().length, 0)
  } finally { await bridge.stop() }
})

test('bridge: a new reply waits for the kept ones, so they arrive in order', async () => {
  const { bridge, sock, http } = await startBridge()
  try {
    ;(bridge as any).status = 'reconnecting'
    await http('POST', '/self/send', { text: 'first, kept' })
    ;(bridge as any).status = 'connected' // back, before the reconnect flush ran
    await http('POST', '/self/send', { text: 'second, new' })
    const texts = sock.sent.map(s => String(s.content.text ?? '')).filter(t => /first, kept|second, new/.test(t))
    assert.deepEqual(texts.map(t => t.includes('first') ? 1 : 2), [1, 2])
  } finally { await bridge.stop() }
})
