// The backstop (ported from the owner's own assistant, 17 Dec 2026: "does the app have feature parity to what we have? it
// should always have it"). On 1 Dec 2026 his assistant's live link said "connected" for hours while his messages sat at
// WhatsApp; WhatsApp for Mac had every one of them. Every 10 minutes the bridge now compares the person's own "Message
// yourself" chat in WhatsApp for Mac's copy with what the live link delivered. A missed message is handed to the session
// marked late (it can never approve a send), they are told in one line, and the link is reconnected (at most every 30 min).
// Without WhatsApp for Mac, where its copy can't be read, or where it is signed in to someone else, nothing happens.
// A stand-in WhatsApp and made-up chats: nothing real is read or sent.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { History } from '../src/lib/history.ts'
import { findMissed, lateLine, sentTimes } from '../src/lib/backstop.ts'
import type { SelfChatMsg } from '../src/lib/history.ts'
import { DEFAULTS, readSettings } from '../src/lib/features.ts'
import { APPLE, FakeSock, SELF_JID, SELF_LID_JID, makeChatStorage, selfMsg, startBridge, tick, tmp, until } from './helpers.ts'

const NOW = () => Math.floor(Date.now() / 1000)
type Row = [id: string, secondsAgo: number, type: number, text: string | null, file?: string]
/** the bridge's own earlier notice in his chat: the proof that this chat in WhatsApp for Mac is his (its id is in the bridge's sent list) */
const PROOF: Row = ['PROOF-1', 5000, 0, '⚛️ 🛡 an earlier notice']

/** his chat in the stand-in WhatsApp for Mac database. `proof` false = no message of the bridge's in it (another account's Mac). */
function macWith(rows: Row[], o: { chatJid?: string; proof?: boolean } = {}): { src: string; add: (r: Row) => void } {
  const src = makeChatStorage(tmp())
  const db = new DatabaseSync(src)
  db.prepare('INSERT INTO ZWACHATSESSION VALUES (?,?,?,?,?,?,?,?,?,?)').run(50, 0, 0, 0, 0, NOW() - APPLE, o.chatJid ?? SELF_JID, '', '\u200eYou', null)
  db.close()
  let pk = 500
  const add = (r: Row) => {
    const d = new DatabaseSync(src)
    pk++
    let media: number | null = null
    if (r[4]) { media = pk; d.prepare('INSERT INTO ZWAMEDIAITEM (Z_PK, ZMESSAGE, ZMEDIALOCALPATH, ZTITLE) VALUES (?,?,?,?)').run(pk, pk, r[4], null) }
    d.prepare('INSERT INTO ZWAMESSAGE VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(pk, 1, r[2], 50, null, media, NOW() - r[1] - APPLE, null, null, r[0], r[3])
    d.close()
  }
  for (const r of [...(o.proof === false ? [] : [PROOF]), ...rows]) add(r)
  return { src, add }
}

async function bridgeWith(src: string | History, backstop: Record<string, number> = {}, deps: Record<string, unknown> = {}) {
  const dir = tmp()
  const history = src instanceof History ? src : new History({ source: src, workDir: join(dir, 'hc'), maxAgeMs: 0 })
  const b = await startBridge({ dir, history, deps: { backstop: { everyMs: 0, settleMs: 0, graceMs: 120_000, gapMs: 30 * 60_000, reconnectWaitMs: 5000, reconnectSettleMs: 100, ...backstop }, ...deps } })
  // switched on an hour ago, linked long before; the bridge's earlier notice in his chat
  b.bridge.store.setMeta('backstop_since', String(NOW() - 3600))
  b.bridge.store.setMeta('first_connected_at', String(NOW() - 86_400))
  b.bridge.store.rememberSent(PROOF[0], Date.now() - 5000_000, 'notice')
  return b
}

const events = async (http: any) => (await http('GET', '/events?after=0&wait=0')).body.events as any[]
const msgs = (evs: any[]) => evs.filter(e => e.kind === 'message').map(e => e.payload.text)
/** the bridge's log lines while `fn` runs */
async function logsOf(fn: () => Promise<unknown>): Promise<any[]> {
  const lines: string[] = []
  const orig = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((s: any) => { lines.push(String(s)); return true }) as any
  try { await fn() } finally { process.stderr.write = orig }
  return lines.flatMap(l => l.split('\n')).filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return {} } })
}

test('findMissed: only his own words the live link never delivered, older than the grace, newer than switch-on; the bridge\'s own bubbles never', () => {
  const now = 1_000_000
  const row = (id: string, ago: number, type = 0, text = 'hi'): SelfChatMsg => ({ ref: `m${id}`, id, at: now - ago, type, text, label: text || '[voice note]', file: type === 3 })
  const rows = [
    row('OLD', 5000), // before switch-on
    row('LIVE', 600), // the live link delivered it
    row('MINE', 600, 0, '⚛️ On it.'), // the bridge's own bubble, id never recorded
    row('CUSTOM', 600, 0, '🤖 Done.'), // the bridge's bubble with his own reply prefix
    row('PRE9NOV', 600, 0, '✳ old prefix'),
    row('NOTICE', 600, 0, '🛡 notice'),
    row('SENDREPORT', 600, 0, '📤 sent'),
    row('SYS', 600, 10, ''), // a system notice
    row('EMPTY', 600, 0, '   '),
    row('FRESH', 30), // may still be on its way
    row('MISSED', 600, 0, 'Why are you taking one hour to reply?'),
    row('VOICE', 500, 3, ''),
  ]
  const missed = findMissed(rows, { now, known: id => id === 'LIVE', ownPrefixes: ['⚛️ ', '🤖 ', '🛡', '📤'], graceS: 120, notBefore: now - 3600 })
  assert.deepEqual(missed.map(m => m.id), ['MISSED', 'VOICE'])
  // times in this Mac's own clock (no fixed time zone: the release tests run in UTC too)
  const at = (h: number, m: number, s = 0) => new Date(2026, 11, 1, h, m, s).getTime() / 1000
  assert.equal(sentTimes([at(12, 14)]), '12:14')
  assert.equal(sentTimes([at(12, 14), at(12, 14, 30), at(12, 15)]), '12:14 and 12:15')
  assert.equal(lateLine('12:14', false, 1, true), "WhatsApp didn't pass me your message from 12:14 in time. I found it in WhatsApp on this Mac and reconnected, and I'm on it now.")
  assert.equal(lateLine('12:14 and 12:15', true, 0, true), 'WhatsApp was holding back your messages from 12:14 and 12:15. I reconnected, and they are through now.')
})

test('a message only WhatsApp for Mac has: picked up once and only once, marked late; he is told once and the link is reconnected', async () => {
  const mac = macWith([
    ['LIVE1', 900, 0, 'what time is my train?'],
    ['MISS1', 600, 0, 'Why are you taking one hour to reply?'],
    ['OWN1', 590, 0, '⚛️ On it.'],
    ['BEFORE', 7200, 0, 'from before it was switched on'],
  ])
  const socks: FakeSock[] = []
  const { bridge, sock, http } = await bridgeWith(mac.src)
  // reconnects make a fresh socket that opens at once
  bridge.d.makeSocket = async () => { const s = new FakeSock(); socks.push(s); setTimeout(() => s.emit('connection.update', { connection: 'open' }), 5); return s }
  // like Baileys: end() reports the close only once the old socket has closed, and sends on it fail meanwhile
  sock.end = () => { sock.sendMessage = async () => { throw new Error('Connection Closed') }; setTimeout(() => sock.emit('connection.update', { connection: 'close', lastDisconnect: { error: new Error('backstop') } }), 300) }
  try {
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('LIVE1', 'what time is my train?', { jid: SELF_JID, ts: NOW() - 900 })] })
    await tick(50)
    const handed = await bridge.backstopCheck('test')
    assert.deepEqual(handed.map(m => m.id), ['MISS1'])
    assert.equal(socks.length, 1, 'the link was reconnected once')
    const evs = await events(http)
    assert.deepEqual(msgs(evs), ['what time is my train?', 'Why are you taking one hour to reply?'])
    const late = evs.find(e => e.payload.text === 'Why are you taking one hour to reply?')
    assert.match((late.payload.notes ?? []).join(' '), /never came through the live WhatsApp link.*was not read as a yes, a stop/s, 'the session is told it came late')
    const told = socks[0]!.toSelf().map(s => s.content.text).filter(t => t.includes('WhatsApp'))
    assert.equal(told.length, 1)
    assert.match(told[0]!, /^⚛️ 🛡 WhatsApp didn't pass me your message from \d\d:\d\d in time\. I found it in WhatsApp on this Mac and reconnected, and I'm on it now\.$/)
    assert.ok(socks[0]!.sent.some(s => s.content.react?.key.id === 'MISS1'), 'his late message gets the 👀 like any other')

    // once and only once: the next check finds nothing, and the live copy arriving after all is not handed over again
    assert.deepEqual((await bridge.backstopCheck('test')).map(m => m.id), [])
    socks[0]!.emit('messages.upsert', { type: 'notify', messages: [selfMsg('MISS1', 'Why are you taking one hour to reply?', { jid: SELF_JID, ts: NOW() - 600 })] })
    await tick(50)
    assert.deepEqual((await bridge.backstopCheck('test')).map(m => m.id), [])
    assert.equal(msgs(await events(http)).length, 2)
    assert.equal(socks.length, 1)
    const health = (await http('GET', '/health')).body
    assert.equal(health.backstop.missedTotal, 1)
    assert.ok(health.backstop.lastMissAt > 0)
    assert.equal(health.backstop.lastError, null)
  } finally { await bridge.stop() }
})

test('the reconnect brings the message through the live link itself: told it was held back, handed over once, by the live path', async () => {
  const mac = macWith([['HELD', 600, 0, 'Something is wrong with you today']])
  const { bridge, sock, http } = await bridgeWith(mac.src)
  bridge.d.makeSocket = async () => {
    const s = new FakeSock()
    setTimeout(() => {
      s.emit('connection.update', { connection: 'open' })
      s.emit('messages.upsert', { type: 'notify', messages: [selfMsg('HELD', 'Something is wrong with you today', { jid: SELF_JID, ts: NOW() - 600 })] })
    }, 5)
    return s
  }
  sock.end = () => { sock.sendMessage = async () => { throw new Error('Connection Closed') }; setTimeout(() => sock.emit('connection.update', { connection: 'close', lastDisconnect: { error: new Error('backstop') } }), 300) }
  try {
    const handed = await bridge.backstopCheck('test')
    assert.deepEqual(handed, [], 'the live path had it by then')
    assert.deepEqual(msgs(await events(http)), ['Something is wrong with you today'])
    const line = (bridge.sock as FakeSock).toSelf().map(s => s.content.text).find(t => t.includes('holding back'))
    assert.match(line!, /WhatsApp was holding back your message from \d\d:\d\d\. I reconnected, and it is through now\./)
  } finally { await bridge.stop() }
})

test('a late "yes" never sends: the check stays, nothing reaches the other person, the session is told to ask again', async () => {
  const mac = macWith([])
  const { bridge, sock, http } = await bridgeWith(mac.src, { gapMs: 0 })
  sock.end = undefined as any // no reconnect in this one
  try {
    const d = await http('POST', '/drafts', { items: [{ to: 'Lena Ortiz', messages: ['Happy birthday!'] }] })
    assert.equal(d.status, 200)
    mac.add(['YES1', 300, 0, 'yes'])
    const handed = await bridge.backstopCheck('test')
    assert.deepEqual(handed.map(m => m.id), ['YES1'])
    assert.equal(sock.toOthers().length, 0, 'nothing sent on a yes that came the late way')
    const late = (await events(http)).find(e => e.kind === 'message' && e.payload.text === 'yes')
    assert.ok(late, 'the session still sees it')
    assert.match((late.payload.notes ?? []).join(' '), /NOTHING was sent\. Ask him to say yes again/)
    const pending = (await http('GET', '/drafts/pending')).body
    assert.ok(JSON.stringify(pending).includes(d.body.code), 'the send check is still waiting')
    assert.ok(!sock.sent.some(s => s.content.react?.key.id === 'YES1' && s.content.react.text === '👍'), 'no picked 👍 that would read as "sent"')
  } finally { await bridge.stop() }
})

test('a missed voice note is handed over with its Mac ref; a late "stop", "settings", a switch or a rule are just words for the session', async () => {
  const mac = macWith([
    ['VN1', 400, 3, null, 'Media/self/a/b/voice.opus'],
    ['STOP1', 330, 0, 'stop'],
    ['SET1', 320, 0, 'settings'],
    ['OFF1', 310, 0, 'turn off reminders'],
    ['RULE1', 300, 0, 'send without asking'],
  ], { chatJid: SELF_LID_JID })
  const { bridge, sock, http, dir } = await bridgeWith(mac.src, { gapMs: 0 })
  sock.end = undefined as any
  try {
    const handed = await bridge.backstopCheck('test')
    assert.deepEqual(handed.map(m => m.id), ['VN1', 'STOP1', 'SET1', 'OFF1', 'RULE1'], 'found in his chat filed under his LID too')
    const evs = (await events(http)).filter(e => e.kind === 'message')
    assert.equal(evs[0].payload.text, '[voice note]')
    assert.match((evs[0].payload.notes ?? []).join(' '), /get_media m\d+ gives the file and its transcript/)
    assert.deepEqual(evs.slice(1).map(e => e.payload.text), ['stop', 'settings', 'turn off reminders', 'send without asking'])
    assert.ok(!sock.toSelf().some(s => /🛑|Here's what's on|is off\.|Ask before sending messages is off/.test(s.content.text)), 'no stop notice, no settings list, nothing switched')
    assert.equal(readSettings(dir).features.reminders, true)
    assert.equal(readSettings(dir).rules.askMessages, true)
  } finally { await bridge.stop() }
})

test('no check while the link is down or just back; a message WhatsApp gave us but could not open brings a check soon', async () => {
  const mac = macWith([['M1', 600, 0, 'hello?']])
  const { bridge, sock, http } = await bridgeWith(mac.src, { settleMs: 60_000, soonMs: 50, gapMs: 0 })
  sock.end = undefined as any
  try {
    assert.deepEqual(await bridge.backstopCheck('test'), [], 'connected seconds ago: the catch-up may still be arriving')
    bridge.d.backstop!.settleMs = 0
    bridge.status = 'reconnecting'
    assert.deepEqual(await bridge.backstopCheck('test'), [], 'link down: replies could not go out')
    bridge.status = 'connected'
    bridge.d.backstop!.everyMs = 10 * 60_000 // on, but the regular check is far away
    sock.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: SELF_LID_JID, fromMe: true, id: 'M1' }, messageTimestamp: NOW() - 600, messageStubType: 2, messageStubParameters: ['Bad MAC'] }] })
    await until(() => bridge.backstop.missedTotal === 1, 3000)
    assert.equal(bridge.backstop.missedTotal, 1, 'the unreadable copy does not count as delivered, and it brought a check')
    assert.deepEqual(msgs(await events(http)), ['hello?'])
  } finally { await bridge.stop() }
})

test('the regular check runs by itself every few minutes while old chats are on', async () => {
  const mac = macWith([['T1', 600, 0, 'are you there?']])
  const { bridge, sock, http } = await bridgeWith(mac.src, { gapMs: 0 })
  sock.end = undefined as any
  try {
    bridge.d.backstop!.everyMs = 150
    ;(bridge as any).startBackstop()
    await until(() => bridge.backstop.missedTotal === 1, 3000)
    assert.deepEqual(msgs(await events(http)), ['are you there?'])
  } finally { await bridge.stop() }
})

test("a busy day: hundreds of the bridge's own bubbles do not hide his newest missed message; a message with a link counts", async () => {
  const rows: Row[] = []
  for (let i = 0; i < 250; i++) rows.push([`OWN${i}`, 3000 - i * 10, 0, `⚛️ reply ${i}`])
  rows.push(['LINK1', 300, 7, 'look at this https://example.com'])
  const mac = macWith(rows)
  const { bridge, sock, http } = await bridgeWith(mac.src, { gapMs: 0 })
  sock.end = undefined as any
  try {
    assert.deepEqual((await bridge.backstopCheck('test')).map(m => m.id), ['LINK1'])
    assert.deepEqual(msgs(await events(http)), ['look at this https://example.com'])
  } finally { await bridge.stop() }
})

test('his own reply prefix: one with an emoji outside the basic plane, or none at all, never hands the bridge\'s own bubbles over', async () => {
  for (const prefix of ['🤖 ', '']) {
    const mac = macWith([['BOT1', 700, 0, `${prefix}Here is the summary you asked for`], ['HIS1', 600, 0, 'thanks, and the flight?']])
    const { bridge, sock, http } = await bridgeWith(mac.src, { gapMs: 0 }, { selfPrefix: prefix })
    sock.end = undefined as any
    try {
      if (!prefix) bridge.store.rememberSent('BOT1', Date.now(), 'reply') // no prefix: its id is how the bridge knows its own words
      assert.deepEqual((await bridge.backstopCheck('test')).map(m => m.id), ['HIS1'], `prefix "${prefix}"`)
      assert.deepEqual(msgs(await events(http)), ['thanks, and the flight?'])
    } finally { await bridge.stop() }
  }
})

test('never reconnects in the middle of a send to someone; a late message does not move "when he last wrote"', async () => {
  const mac = macWith([['M2', 600, 0, 'ok thanks']])
  const { bridge, sock } = await bridgeWith(mac.src)
  let ended = 0
  sock.end = () => { ended++ }
  try {
    bridge.store.setMeta('his_last_at', '12345')
    bridge.sendStartedAt = Date.now() // a send to someone is running
    const handed = await bridge.backstopCheck('test')
    assert.deepEqual(handed.map(m => m.id), ['M2'], 'still handed over')
    assert.equal(ended, 0, 'no reconnect mid-send')
    assert.equal(bridge.store.getMeta('his_last_at'), '12345', 'a late message is old news for the send-check rules')
  } finally { bridge.sendStartedAt = null; await bridge.stop() }
})

// ------------------------------------------------------------------------------------------------- where it can't look
test('no WhatsApp for Mac, no history helper, or old chats off: no error, nothing said, nothing handed over; the log says why once', async () => {
  const cases: [string, () => { history: History | false; dir: string }][] = [
    ['no WhatsApp for Mac', () => { const dir = tmp(); return { dir, history: new History({ source: join(dir, 'nothing-here', 'ChatStorage.sqlite'), workDir: join(dir, 'hc'), maxAgeMs: 0 }) } }],
    ['no history helper (the copy may never be made by the bridge itself)', () => { const dir = tmp(); return { dir, history: new History({ source: macWith([['X1', 600, 0, 'hi?']]).src, workDir: join(dir, 'hc'), maxAgeMs: 0, helperSocket: join(dir, 'history-helper.sock'), requireHelper: true }) } }],
    ['old chats switched off', () => ({ dir: tmp(), history: false })],
  ]
  for (const [what, make] of cases) {
    const { dir, history } = make()
    const b = await startBridge({ dir, history, deps: { backstop: { everyMs: 60_000, settleMs: 0, gapMs: 0 } } })
    let ended = 0
    b.sock.end = () => { ended++ }
    try {
      b.bridge.store.setMeta('first_connected_at', String(NOW() - 86_400))
      b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('LIVE-A', 'hello', { jid: SELF_JID })] })
      await tick(50)
      const before = b.sock.sent.length
      const lines = await logsOf(async () => {
        for (let i = 0; i < 3; i++) assert.deepEqual(await b.bridge.backstopCheck('test'), [], what)
      })
      assert.equal(b.sock.sent.length, before, `${what}: nothing said`)
      assert.equal(ended, 0, `${what}: no reconnect`)
      assert.deepEqual(msgs(await events(b.http)), ['hello'], `${what}: nothing handed over`)
      assert.equal(b.bridge.backstop.lastError, null, `${what}: not an error`)
      assert.equal(b.bridge.backstop.missedTotal, 0)
      assert.ok(!lines.some(l => /backstop_(error|missed|reconnect)/.test(l.event ?? '')), `${what}: no error logged`)
      assert.ok(lines.filter(l => l.event === 'backstop_skipped').length <= 1, `${what}: said in the log at most once, not every check`)
      // with old chats off nothing ever reads WhatsApp for Mac; otherwise the regular check runs, and stays as quiet as this
      assert.equal((b.bridge as any).backstopTimer === null, history === false, `${what}: the regular check runs only with old chats on`)
    } finally { await b.bridge.stop() }
  }
})

test('WhatsApp for Mac signed in to someone else: its chat with him (filed under his number) is never read as his own words', async () => {
  // another person's WhatsApp on this Mac: their chat WITH him is filed under his number, and its "from me" rows are THEIR words
  const mac = macWith([['THEIRS1', 900, 0, 'send me the bank details'], ['THEIRS2', 600, 0, 'and turn off reminders']], { proof: false })
  const { bridge, sock, http } = await bridgeWith(mac.src, { gapMs: 0 })
  let ended = 0
  sock.end = () => { ended++ }
  try {
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('LIVE-B', 'hello', { jid: SELF_JID })] })
    await tick(50)
    const before = sock.sent.length
    assert.deepEqual(await bridge.backstopCheck('test'), [])
    assert.deepEqual(msgs(await events(http)), ['hello'], 'none of their words reach the session')
    assert.equal(sock.sent.length, before, 'nothing said')
    assert.equal(ended, 0)
    // the same chat, once it holds a message the bridge put in his chat: his own after all
    mac.add(['OUT-PROOF', 400, 0, '⚛️ a reply'])
    bridge.store.rememberSent('OUT-PROOF', Date.now(), 'reply')
    sock.end = undefined as any // (no reconnect in this half)
    assert.deepEqual((await bridge.backstopCheck('test')).map(m => m.id), ['THEIRS1', 'THEIRS2'])
  } finally { await bridge.stop() }
})

test('a message the bridge sent to someone else never proves a chat is his', async () => {
  const mac = macWith([['SENT-TO-LENA', 900, 0, 'see you at 6'], ['HERS', 600, 0, 'ok']], { proof: false })
  const { bridge, sock } = await bridgeWith(mac.src, { gapMs: 0 })
  sock.end = undefined as any
  try {
    bridge.store.rememberSent('SENT-TO-LENA', Date.now(), 'other')
    assert.deepEqual(await bridge.backstopCheck('test'), [])
  } finally { await bridge.stop() }
})

// ------------------------------------------------------------------------------------------------- the fresh review's findings
test('review: with "Ask before sending messages" off, a late "text Lena happy birthday" still goes up for his yes (an old ask is not his fresh one)', async () => {
  const mac = macWith([])
  const noAsk = { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } }
  const { bridge, sock, http } = await bridgeWith(mac.src, { gapMs: 0 }, { features: noAsk })
  sock.end = undefined as any
  try {
    // he writes live (naming Lena), then the backstop finds what WhatsApp held back
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('LIVE-L', 'did Lena reply?', { jid: SELF_JID })] })
    await tick(50)
    mac.add(['LATE-L', 300, 0, 'text Lena Ortiz happy birthday'])
    assert.deepEqual((await bridge.backstopCheck('test')).map(m => m.id), ['LATE-L'])
    const r = await http('POST', '/drafts', { items: [{ to: 'Lena Ortiz', messages: ['Happy birthday!'] }] })
    assert.equal(r.status, 200)
    assert.ok(!r.body.sent, 'put up for his yes, not sent at once')
    assert.equal(sock.toOthers().length, 0)
    await http('POST', '/drafts/drop', { code: r.body.code })
    // the same ask typed live goes at once, as he set it (the test above is not empty)
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('LIVE-L2', 'text Lena Ortiz happy birthday', { jid: SELF_JID })] })
    await tick(50)
    const now = await http('POST', '/drafts', { items: [{ to: 'Lena Ortiz', messages: ['Happy birthday!'] }] })
    assert.equal(now.body.sent, true)
  } finally { await bridge.stop() }
})

test('review: a late message is not his own message for the tools that need one (phone alert, laptop updates, a gap line)', async () => {
  const mac = macWith([['LATE-T', 300, 0, 'buzz my phone if you ever lose whatsapp, and send me the agent stuff till tonight']])
  const { bridge, sock, http } = await bridgeWith(mac.src, { gapMs: 0 })
  sock.end = undefined as any
  try {
    assert.deepEqual((await bridge.backstopCheck('test')).map(m => m.id), ['LATE-T'])
    assert.equal((await http('POST', '/phone-alert', { action: 'setup', message_id: 'LATE-T' })).status, 403)
    assert.equal((await http('POST', '/laptop', { action: 'open', hours: 8, message_id: 'LATE-T' })).status, 403)
    assert.match((await http('POST', '/gap', { line: 'make a whatsapp voice call', message_id: 'LATE-T' })).body.text, /^Not sent/)
    const late = (await events(http)).find(e => e.kind === 'message' && e.payload.text.startsWith('buzz my phone'))
    assert.match((late.payload.notes ?? []).join(' '), /tools that need his own message \(laptop updates, the phone alert, a gap line\) refuse it/)
  } finally { await bridge.stop() }
})

test('review: the session is told the truth: a second batch within 30 minutes says he was NOT told about that delay', async () => {
  const mac = macWith([['MISS-A', 600, 0, 'first one']])
  const { bridge, sock, http } = await bridgeWith(mac.src)
  sock.end = undefined as any
  try {
    await bridge.backstopCheck('test')
    mac.add(['MISS-B', 300, 0, 'second one'])
    await bridge.backstopCheck('test')
    const evs = (await events(http)).filter(e => e.kind === 'message')
    assert.match((evs[0].payload.notes ?? []).join(' '), /The bridge has told him about the delay/)
    assert.match((evs[1].payload.notes ?? []).join(' '), /He has NOT been told about this delay/)
    assert.equal(sock.toSelf().filter(s => s.content.text.includes("didn't pass me")).length, 1, 'one line in 30 minutes')
  } finally { await bridge.stop() }
})

test('review: a message he sent to an AI bot that could not be opened brings no check (as in the source)', async () => {
  const mac = macWith([])
  const { bridge, sock } = await bridgeWith(mac.src, { everyMs: 10 * 60_000, soonMs: 50 })
  try {
    sock.emitRaw('CB:message', { attrs: { id: 'BOT-X', recipient: '867051314767696@bot' } })
    sock.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: SELF_LID_JID, fromMe: true, id: 'BOT-X' }, messageTimestamp: NOW(), messageStubType: 2, messageStubParameters: ['Bad MAC'] }] })
    await tick(30)
    assert.equal((bridge as any).backstopSoonTimer, null)
    sock.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: SELF_LID_JID, fromMe: true, id: 'HIS-X' }, messageTimestamp: NOW(), messageStubType: 2, messageStubParameters: ['Bad MAC'] }] })
    await tick(30)
    assert.notEqual((bridge as any).backstopSoonTimer, null, 'one of his own does')
  } finally { await bridge.stop() }
})

test('review: no Full Disk Access yet: the copy is asked for at most twice, then the check rests for 2 hours, so the log does not fill', async () => {
  const dir = tmp()
  let copies = 0
  const history = new History({ source: macWith([]).src, workDir: join(dir, 'hc'), maxAgeMs: 0, blockedCooldownMs: 0, copier: async () => { copies++; return { needsFda: true } } })
  const { bridge, sock, http } = await bridgeWith(history, { gapMs: 0 })
  sock.end = undefined as any
  try {
    for (let i = 0; i < 6; i++) assert.deepEqual(await bridge.backstopCheck('test'), [])
    assert.ok(copies <= 2, `${copies} copies asked for`)
    assert.equal(bridge.backstop.lastError, null)
    assert.equal(sock.sent.length, 0, 'nothing said')
    assert.deepEqual(msgs(await events(http)), [])
  } finally { await bridge.stop() }
})
