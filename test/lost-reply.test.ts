// An answer that never left the terminal (17 Dec 2026, ported from the owner's assistant). His words there: "why is it
// that you say on it and don't respond on WhatsApp. this is broken" / "He does not respond, he only reacts". The session
// (moved to another model) wrote its answers in its terminal and never called reply; he got "On it." and nothing.
// A stand-in WhatsApp and a written-out chat file: nothing real is read or sent. Every bridge story fails without
// src/lib/lost-reply.ts and its wiring in the bridge.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decideLost, judgeWords, messageMark, nudgeMark, parseRows, plainAck, readTurn, readyToRead, type TurnRead } from '../src/lib/lost-reply.ts'
import { decideNoAnswer } from '../src/lib/no-answer.ts'
import { queueState } from '../src/lib/watchdog.ts'
import { renderRecovered } from '../src/channel.ts'
import { selfMsg, startBridge, tmp, until } from './helpers.ts'

// ---- the chat file, as Claude Code writes it ------------------------------------------------------------------------

const ts = () => new Date().toISOString()
let n = 0
const row = (o: any) => JSON.stringify({ uuid: `u${++n}`, timestamp: ts(), ...o })
const userPrompt = (body: string) => row({ type: 'user', message: { role: 'user', content: body } })
const hisMessage = (id: string, text: string) => userPrompt(`<channel source="whatsapp" message_id="${id}" ts="${ts()}">\n${text}\n</channel>`)
const bridgeNote = (text: string) => userPrompt(`<channel source="whatsapp" kind="bridge_note">\n[bridge] ${text}\n</channel>`)
const said = (text: string, model = 'claude-sonnet-5-5') => row({ type: 'assistant', message: { model, content: [{ type: 'text', text }] } })
let t = 0
const tool = (name: string, input: any = {}) => { const id = `toolu_${++t}`; return { id, line: row({ type: 'assistant', message: { model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', id, name, input }] } }) } }
const result = (id: string, text: string, isError = false) => row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...(isError ? { is_error: true } : {}) }] } })
const apiError = (text: string) => row({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text }] } })
const turnOf = (lines: string[], marks: string[]) => readTurn(parseRows(lines.join('\n')), marks)

test('readTurn: the turn after his message, up to the next prompt; answered, failed, reacted, a job, an error line', () => {
  const r1 = tool('mcp__whatsapp__reply', { text: 'Pause hands, then pay.' })
  const lines = [
    hisMessage('A1', 'How do we solve this'), r1.line, result(r1.id, 'sent (1 message)'), said('Told him how to pay.'),
    hisMessage('A2', "Isn't there a permanent fix?"), userPrompt('Your response above was stopped by a safety classifier.'), // not a new prompt
    said('No clean way to fake it. The real fix is the Play Store.'),
    hisMessage('A3', 'Done?'),
  ]
  const a1 = turnOf(lines, [messageMark('A1')])
  assert.equal(a1.answered, true)
  const a2 = turnOf(lines, [messageMark('A2')])
  assert.deepEqual([a2.found, a2.answered, a2.failed, a2.finalText], [true, false, false, 'No clean way to fake it. The real fix is the Play Store.'])
  assert.ok(a2.promptId && a2.startedAt && a2.endedAt! >= a2.startedAt!)
  assert.equal(turnOf(lines, [messageMark('A3')]).finalText, null, 'turn not written yet')
  assert.equal(turnOf(lines, [messageMark('ZZ')]).found, false)
  const f = tool('mcp__whatsapp__reply', { text: 'x' })
  const failed = turnOf([hisMessage('F1', 'link?'), f.line, result(f.id, 'error: WhatsApp not connected yet', true), said('The reply failed.')], [messageMark('F1')])
  assert.deepEqual([failed.answered, failed.failed], [false, true])
  const re = tool('mcp__whatsapp__react', { emoji: '✅' })
  assert.equal(turnOf([hisMessage('R1', 'thanks'), re.line, result(re.id, 'reacted')], [messageMark('R1')]).reacted, true)
  const job = tool('mcp__whatsapp__job_start', { title: 'October photos' })
  assert.equal(turnOf([hisMessage('J1', 'sort the october photos'), job.line, said("I've started a helper.")], [messageMark('J1')]).startedJob, true)
  const err = turnOf([hisMessage('E1', 'Done?'), apiError("You've hit your weekly limit · resets 11:30am")], [messageMark('E1')])
  assert.deepEqual([err.errored, err.finalText], [true, null], 'an error line is never words')
  // another server's "reply" (a Slack connector) is not an answer to him
  const slack = tool('mcp__claude_ai_Slack__reply', { text: 'hi team' })
  assert.equal(turnOf([hisMessage('S1', 'what did the team say?'), slack.line, result(slack.id, 'ok'), said('They said Friday.')], [messageMark('S1')]).answered, false)
  // a cut first line (the tail of a big file) is skipped, not fatal
  assert.equal(readTurn(parseRows('{"type":"assi' + '\n' + hisMessage('C1', 'hi') + '\n' + said('Hello!')), [messageMark('C1')]).finalText, 'Hello!')
  // the nudge's own mark finds the turn that answered the nudge
  const nd = [hisMessage('N1', 'Done?'), said('Nothing is running.'), bridgeNote(`${nudgeMark('N1')} ...`), said('Nothing is running right now.')]
  assert.equal(turnOf(nd, [nudgeMark('N1')]).finalText, 'Nothing is running right now.')
})

test('judgeWords: words for him go; notes about him, reports, tool dumps, error lines and anything key-like never do; "no reply needed" is silence', () => {
  assert.equal(judgeWords("Nothing's running right now. The Play Store fix hasn't started."), 'send')
  assert.equal(judgeWords('He\'s saved in your phone as "Sunil D", so the name didn\'t match.'), 'send', '"He" about someone else, written to him')
  assert.equal(judgeWords('She said the offer goes out tomorrow.'), 'send', 'someone else in the third person')
  assert.equal(judgeWords("Answered his question about the train."), 'nudge')
  assert.equal(judgeWords('He only said ok, nothing to answer.'), 'nudge', 'him in the third person, no "you"')
  assert.equal(judgeWords('The user asked about prices; I checked three shops.'), 'nudge')
  assert.equal(judgeWords("Maya's question is answered: the cheapest is 2,39,609.", ['Maya']), 'nudge', 'his own name, no "you"')
  assert.equal(judgeWords('Maya, the cheapest one is at Croma. You can pick it up today.', ['Maya']), 'send', 'his name as a greeting, written to him')
  assert.equal(judgeWords('Told the laptop chat to stay off the phone.'), 'nudge')
  assert.equal(judgeWords('API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'), 'nudge')
  assert.equal(judgeWords("You've hit your weekly limit · resets 11:30am"), 'nudge')
  assert.equal(judgeWords('Error: ENOENT: no such file or directory'), 'nudge')
  assert.equal(judgeWords('{"ok":true,"ids":["OUT1"]}'), 'nudge', 'a tool result')
  assert.equal(judgeWords('Called mcp__whatsapp__reply with the price.'), 'nudge')
  assert.equal(judgeWords('Sent to 15550100002@s.whatsapp.net'), 'nudge')
  assert.equal(judgeWords('```\nls -la\n```'), 'nudge')
  assert.equal(judgeWords('Here is the key: sk-ant-abcdefghijklmnop1234'), 'nudge')
  assert.equal(judgeWords('No reply needed: he said thanks.'), 'silent')
  assert.equal(judgeWords(''), 'nudge')
  assert.ok(plainAck('thanks!') && plainAck('ok') && plainAck('👍') && plainAck('Thank you so much'))
  assert.ok(!plainAck('Done?') && !plainAck('is the deck sent?') && !plainAck('ok what about Lena'))
})

test('decideLost: the turn ended and settled; answered = nothing; words for him go; a note = one nudge; a reaction is not an answer; a job, an error, a bridge question = never sent', () => {
  const now = 10_000_000
  const target = { id: 'M1', at: now - 60_000, text: 'Done?' }
  const words: TurnRead = { found: true, answered: false, failed: false, reacted: false, startedJob: false, errored: false, finalText: 'Nothing is running.', promptId: 'p1', promptText: null, startedAt: now - 59_000, endedAt: now - 50_000, nextAt: null }
  const base = { now, target, handled: new Map<string, string>(), turn: false as boolean | null, idleForMs: 30_000, heldWaiting: false, jobAfter: false, read: words }
  assert.deepEqual(decideLost(base), { do: 'send', text: 'Nothing is running.' })
  assert.equal(decideLost({ ...base, turn: true }).do, 'wait', 'mid-turn')
  assert.equal(decideLost({ ...base, turn: null }).do, 'wait', "can't tell")
  assert.equal(decideLost({ ...base, idleForMs: 2000 }).do, 'wait', 'just went idle')
  assert.equal(decideLost({ ...base, heldWaiting: true }).do, 'wait')
  assert.equal(decideLost({ ...base, jobAfter: true }).do, 'wait')
  assert.equal(decideLost({ ...base, target: { ...target, at: now - 5000 } }).do, 'wait', 'too new')
  assert.equal(decideLost({ ...base, target: { ...target, at: now - 7 * 3600_000 } }).do, 'wait', 'too old')
  assert.equal(decideLost({ ...base, read: { ...words, found: false } }).do, 'wait')
  assert.equal(decideLost({ ...base, handled: new Map([['M1', 'sent']]) }).do, 'wait', 'never twice')
  assert.equal(decideLost({ ...base, reachedDuringTurn: true }).do, 'silent', 'an answer reached him during the turn')
  assert.equal(decideLost({ ...base, read: { ...words, answered: true } }).do, 'silent', 'a tool whose outcome the bridge tells him')
  assert.equal(decideLost({ ...base, read: { ...words, startedJob: true } }).do, 'silent')
  assert.equal(decideLost({ ...base, read: { ...words, errored: true, finalText: null } }).do, 'wait', 'an error line: never sent')
  assert.equal(decideLost({ ...base, asked: 'own' }).do, 'silent', 'the bridge asked him something in that turn: its question is the answer')
  assert.deepEqual(decideLost({ ...base, asked: 'open' }), { do: 'wait', why: 'a bridge question waits for their answer' }, 'a later question stays the last thing he sees')
  assert.equal(decideLost({ ...base, read: { ...words, failed: true } }).do, 'nudge')
  assert.equal(decideLost({ ...base, read: { ...words, finalText: 'Answered his question.' } }).do, 'nudge')
  assert.equal(decideLost({ ...base, read: { ...words, finalText: 'No reply needed.' } }).do, 'silent')
  assert.deepEqual(decideLost({ ...base, read: { ...words, reacted: true } }), { do: 'send', text: 'Nothing is running.' }, 'a ✅ plus an answer: the answer goes')
  assert.equal(decideLost({ ...base, read: { ...words, reacted: true, finalText: null } }).do, 'nudge', 'a ✅ alone on a question is no answer ("he only reacts")')
  assert.equal(decideLost({ ...base, target: { ...target, text: 'thanks!' }, read: { ...words, reacted: true, finalText: null } }).do, 'silent', 'a ✅ to a thanks stays a ✅')
  const nudged = { ...base, handled: new Map([['M1', 'nudged']]) }
  assert.deepEqual(decideLost(nudged), { do: 'send', text: 'Nothing is running.' })
  assert.equal(decideLost({ ...nudged, read: { ...words, finalText: 'Answered his question.' } }).do, 'silent', 'never a second nudge')
  assert.equal(decideLost({ ...nudged, read: { ...words, failed: true } }).do, 'silent')
  assert.equal(readyToRead({ ...base, target: null }).ok, false)
})

test('no-answer after the guard: a message the guard nudged gets no second note and no lines; one it judged gets no note, lines while a job runs still come', () => {
  const t0 = 1_000_000_000
  const target = { id: 'A', at: t0 }
  assert.equal(decideNoAnswer({ now: t0 + 11 * 60_000, target, lastTalkAt: null, working: false, prev: null, guard: 'nudged' }).action.do, 'none')
  assert.equal(decideNoAnswer({ now: t0 + 11 * 60_000, target, lastTalkAt: null, working: true, prev: null, guard: 'nudged' }).action.do, 'none')
  assert.equal(decideNoAnswer({ now: t0 + 11 * 60_000, target, lastTalkAt: null, working: false, prev: null, guard: 'judged' }).action.do, 'none')
  assert.equal(decideNoAnswer({ now: t0 + 11 * 60_000, target, lastTalkAt: null, working: true, prev: null, guard: 'judged' }).action.do, 'line')
  assert.equal(decideNoAnswer({ now: t0 + 11 * 60_000, target, lastTalkAt: null, working: false, prev: null }).action.do, 'nudge', 'without the guard: as before')
})

// ---- the bridge, end to end: stand-in WhatsApp, a fake session and its chat file ----------------------------------

const FAST = { burstMs: 30, slowMs: 120, steerWaitMs: 80, holdMaxMs: 150, pumpMs: 20, progressMs: 3_600_000, stopAgainMs: 60_000, boardTickMs: 3_600_000, unknownHoldMs: 150, interruptRetryMs: 100, hardStopSettleMs: 20, verdictWaitMs: 100, talkGapMs: 0, maxQuietLines: 2, remindTickMs: 3_600_000, taskSettleMs: 60, lostReplyTickMs: 0, lostMinAgeMs: 0, lostSettleMs: 0 }

async function rig(o: { now?: () => number } = {}) {
  const dir = tmp()
  const chats = tmp()
  const s = { turn: false as boolean | null, chat: randomUUID() }
  const b = await startBridge({
    dir, now: o.now,
    deps: {
      timings: FAST, thinkerTranscripts: chats,
      turnRunning: async () => s.turn,
      talk: async () => ({ emoji: '🔍', route: 'new' as const, say: 'On it.' }),
    },
  })
  // the live session's chat id, as scripts/run-session.sh notes it at every start
  const startSession = () => {
    s.chat = randomUUID()
    writeFileSync(join(dir, 'session-chat.json'), JSON.stringify({ sessionId: s.chat, at: Date.now() }))
    writeFileSync(join(chats, `${s.chat}.jsonl`), '')
  }
  startSession()
  const write = (...lines: string[]) => appendFileSync(join(chats, `${s.chat}.jsonl`), lines.join('\n') + '\n')
  const texts = () => b.sock.toSelf().map((m: any) => (m.content.text as string).replace(/^⚛️ /, ''))
  const events = async () => (await b.http('GET', '/events?after=0&wait=0')).body.events as any[]
  const delivered = () => (b.bridge.store.db.prepare("SELECT payload FROM inbox WHERE kind='message'").all() as any[]).map(r => JSON.parse(r.payload).id)
  const send = async (id: string, text: string) => {
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg(id, text, o.now ? { ts: Math.floor(o.now() / 1000) } : {})] })
    await until(() => delivered().includes(id))
    assert.ok(delivered().includes(id), `${id} reached the session's queue`)
  }
  return { ...b, s, write, texts, events, send, startSession, chats }
}

test('17 Dec: his "Done?" got only "On it.", the session wrote its answer in the terminal: the bridge sends that answer, quoting his message, once', async () => {
  const r = await rig()
  try {
    await r.send('D1', 'Done?')
    r.write(hisMessage('D1', 'Done?'), said("Nothing's running right now. The Play Store fix hasn't started: I was waiting for your go on it."))
    const act = await r.bridge.lostReplyTick()
    assert.equal(act?.do, 'send')
    const last = r.sock.toSelf().at(-1)!
    assert.equal(last.content.text.replace(/^⚛️ /, ''), "Nothing's running right now. The Play Store fix hasn't started: I was waiting for your go on it.")
    assert.equal(last.opts?.quoted?.key?.id, 'D1', 'it quotes the message it answers')
    const n = r.texts().length
    assert.equal(await r.bridge.lostReplyTick(), null, 'nothing more to do')
    assert.equal(r.texts().length, n, 'sent once')
    assert.equal(queueState(r.bridge.store.db, null).unanswered.length, 0, 'it counts as answered (the watchdog hands nothing over)')
    await r.send('D2', 'and the OTP?') // the session hears about it with his next message
    const msgs = (await r.events()).filter(e => e.kind === 'message')
    assert.match(msgs.at(-1).payload.notes.join('\n'), /written in the terminal, not sent; the bridge sent those words to him/)
  } finally { await r.bridge.stop() }
})

test('two quick messages, each answered in its own turn in the terminal: both answers go, in order, each quoting its own message', async () => {
  const r = await rig()
  try {
    await r.send('P1', 'is the deck live?')
    r.write(hisMessage('P1', 'is the deck live?'), said('Not yet: it waits on three fixes.'))
    await r.send('P2', 'and the offer letter?')
    r.write(hisMessage('P2', 'and the offer letter?'), said('Not sent: the draft is waiting on your number.'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(await r.bridge.lostReplyTick(), null)
    const out = r.sock.toSelf().filter((m: any) => m.opts?.quoted)
    assert.deepEqual(out.map((m: any) => [m.opts.quoted.key.id, m.content.text.replace(/^⚛️ /, '')]), [
      ['P1', 'Not yet: it waits on three fixes.'],
      ['P2', 'Not sent: the draft is waiting on your number.'],
    ])
  } finally { await r.bridge.stop() }
})

test('a burst the channel merged into one prompt (tagged with its last id) is one turn: its answer goes once', async () => {
  const r = await rig()
  try {
    await r.send('B1', 'find the invoice')
    await r.send('B2', 'the october one')
    r.write(hisMessage('B2', 'find the invoice\nthe october one'), said('Found it: October invoice, ₹4,000, paid on the 3rd.'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(await r.bridge.lostReplyTick(), null)
    assert.equal(r.texts().filter(x => x.includes('October invoice')).length, 1)
  } finally { await r.bridge.stop() }
})

test('the session answered with reply, or with a tool whose outcome the bridge tells him (a send check, a switch): nothing extra goes, no nudge', async () => {
  const r = await rig()
  try {
    await r.send('R1', 'what time is my train?')
    await r.http('POST', '/self/send', { text: 'Your train is at 6:40 pm.' })
    const rep = tool('mcp__whatsapp__reply', { text: 'Your train is at 6:40 pm.' })
    r.write(hisMessage('R1', 'what time is my train?'), rep.line, result(rep.id, 'sent (1 message)'), said('Told him his train time.'))
    await r.send('R2', 'stop the morning brief')
    const sf = tool('mcp__whatsapp__set_feature', { feature: 'headsUp', on: false })
    r.write(hisMessage('R2', 'stop the morning brief'), sf.line, result(sf.id, 'Morning brief is off; the bridge told him.'), said('Switched the morning brief off.'))
    const n = r.texts().length
    const act = await r.bridge.lostReplyTick()
    assert.ok(act === null || act.do === 'silent', JSON.stringify(act))
    assert.equal(r.texts().length, n, 'no duplicate of what he already got')
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, 0, 'and no nudge to repeat it')
  } finally { await r.bridge.stop() }
})

test('"he only reacts": a ✅ with the answer left in the terminal still gets the answer to him; a ✅ alone on a question gets a nudge; a ✅ to a thanks stays a ✅', async () => {
  const r = await rig()
  try {
    await r.send('K1', 'is the deck sent?')
    await r.http('POST', '/self/react', { messageId: 'K1', emoji: '✅' })
    const re = tool('mcp__whatsapp__react', { message_id: 'K1', emoji: '✅' })
    r.write(hisMessage('K1', 'is the deck sent?'), re.line, result(re.id, 'reacted'), said('Yes, the deck went to Lena at 4:10 pm.'))
    assert.equal(queueState(r.bridge.store.db, null).unanswered.length, 0, 'the old count calls a reaction an answer')
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(r.texts().at(-1), 'Yes, the deck went to Lena at 4:10 pm.')
    await r.send('K2', 'and the invoice?')
    await r.http('POST', '/self/react', { messageId: 'K2', emoji: '✅' })
    const re2 = tool('mcp__whatsapp__react', { message_id: 'K2', emoji: '✅' })
    r.write(hisMessage('K2', 'and the invoice?'), re2.line, result(re2.id, 'reacted'))
    let n = r.texts().length
    assert.equal((await r.bridge.lostReplyTick())?.do, 'nudge')
    assert.equal(r.texts().length, n, 'nothing to him, a note to the session')
    r.write(bridgeNote(`${nudgeMark('K2')} ...`), said('Done.'))
    await r.bridge.lostReplyTick()
    await r.send('K3', 'thanks!')
    await r.http('POST', '/self/react', { messageId: 'K3', emoji: '❤️' })
    const re3 = tool('mcp__whatsapp__react', { message_id: 'K3', emoji: '❤️' })
    r.write(hisMessage('K3', 'thanks!'), re3.line, result(re3.id, 'reacted'))
    n = r.texts().length
    const notes = (await r.events()).filter(e => e.kind === 'bridge_note').length
    assert.equal((await r.bridge.lostReplyTick())?.do, 'silent')
    assert.equal(r.texts().length, n)
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, notes, 'no nudge for a thanks')
  } finally { await r.bridge.stop() }
})

test('words that are a note to the terminal are never sent to him: one nudge to the session, then the nudged turn\'s answer goes', async () => {
  const r = await rig()
  try {
    await r.send('T1', 'what did Lena say?')
    r.write(hisMessage('T1', 'what did Lena say?'), said('He asked what Lena said; I read her chat.'))
    const n = r.texts().length
    assert.equal((await r.bridge.lostReplyTick())?.do, 'nudge')
    assert.equal(r.texts().length, n, 'nothing to him')
    const note = (await r.events()).filter(e => e.kind === 'bridge_note').at(-1)
    assert.match(note.payload.summary, /^\[no answer reached him: T1\] Your turn on it ended without an answer reaching him\. His message from \d+ min ago \("what did Lena say\?"\) has had no answer on WhatsApp\. He sees only what goes through the reply tool/)
    assert.equal(await r.bridge.lostReplyTick(), null, 'the nudge has not been taken yet')
    r.write(bridgeNote(note.payload.summary), said('She said the offer goes out tomorrow.'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(r.texts().at(-1), 'She said the offer goes out tomorrow.')
    assert.equal(await r.bridge.lostReplyTick(), null)
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, 1, 'one nudge only')
  } finally { await r.bridge.stop() }
})

test('a nudged turn that still has nothing for him ends it: no second nudge, nothing sent; the 10-minute note does not come on top', async () => {
  let now = Date.now()
  const r = await rig({ now: () => now })
  try {
    await r.send('U1', 'ok so what now')
    r.write(hisMessage('U1', 'ok so what now'), said('He said ok.'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'nudge')
    r.write(bridgeNote(`${nudgeMark('U1')} ...`), said('Nothing to answer there.'))
    const n = r.texts().length
    assert.equal((await r.bridge.lostReplyTick())?.do, 'silent')
    assert.equal(await r.bridge.lostReplyTick(), null)
    assert.equal(r.texts().length, n)
    now += 11 * 60_000
    await (r.bridge as any).boardTick()
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, 1, 'one note in all, not a second at 10 minutes')
    assert.equal(r.texts().length, n, 'and no "still working" line')
  } finally { await r.bridge.stop() }
})

test('"No reply needed" is the session deciding; a usage-limit error line is never sent and the message stays unanswered for the restart', async () => {
  const r = await rig()
  try {
    await r.send('S1', 'thanks for that')
    r.write(hisMessage('S1', 'thanks for that'), said('No reply needed, he said thanks.'))
    await r.send('S2', 'Done?')
    r.write(hisMessage('S2', 'Done?'), apiError("You've hit your weekly limit · resets 11:30am (Asia/Calcutta)"))
    const n = r.texts().length
    await r.bridge.lostReplyTick()
    await r.bridge.lostReplyTick()
    assert.equal(r.texts().length, n, 'nothing to him')
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, 0, 'no nudge either')
    assert.ok(queueState(r.bridge.store.db, null).unanswered.some(u => u.id === 'S2'), '"Done?" still counts as unanswered, so the restart hands it over')
  } finally { await r.bridge.stop() }
})

test('mid-turn, the session has not got it yet, or a job was started for it: the bridge waits', async () => {
  const r = await rig()
  try {
    await r.send('W1', 'find the october invoice')
    r.s.turn = true
    assert.equal(await r.bridge.lostReplyTick(), null, 'mid-turn: not even read')
    r.s.turn = false
    assert.equal(await r.bridge.lostReplyTick(), null, 'no line in the chat file yet')
    const job = tool('mcp__whatsapp__job_start', { title: 'October invoice' })
    r.write(hisMessage('W1', 'find the october invoice'), job.line, result(job.id, 'job #1 started'), said("I've started a helper on it."))
    await r.bridge.lostReplyTick()
    assert.ok(!r.texts().includes("I've started a helper on it."))
  } finally { await r.bridge.stop() }
})

test('a reply that failed: nudged to send it again, the words are not guessed', async () => {
  const r = await rig()
  try {
    await r.send('F1', 'send me the deck link')
    const rep = tool('mcp__whatsapp__reply', { text: 'Here: https://example.com/deck' })
    r.write(hisMessage('F1', 'send me the deck link'), rep.line, result(rep.id, 'error: WhatsApp not connected yet', true), said('The reply failed.'))
    const n = r.texts().length
    assert.equal((await r.bridge.lostReplyTick())?.do, 'nudge')
    assert.equal(r.texts().length, n)
  } finally { await r.bridge.stop() }
})

test('the bridge asked him something of its own after his message (a "say yes" question): the session\'s words never go on top of it', async () => {
  const r = await rig()
  try {
    await r.send('Q1', "don't ask me every time before you send")
    const cr = tool('mcp__whatsapp__change_rule', { rule: 'askMessages', ask: false })
    // the session called the tool (its result came back), but also wrote words after it
    r.write(hisMessage('Q1', "don't ask me every time before you send"), cr.line, result(cr.id, 'error: the bridge is busy', true), said('Waiting on your yes.'))
    r.bridge.store.setMeta('last_self_tag', 'ask')
    r.bridge.store.setMeta('last_self_tag_at', String(Date.now()))
    const n = r.texts().length
    assert.equal((await r.bridge.lostReplyTick())?.do, 'silent')
    assert.equal(r.texts().length, n)
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, 0)
  } finally { await r.bridge.stop() }
})

test('after a restart the fresh session gets his message in the hand-over: that turn is judged, the old session\'s terminal words never go, nothing twice', async () => {
  const r = await rig()
  try {
    await r.send('H1', 'what did Theo say about Friday?')
    r.write(hisMessage('H1', 'what did Theo say about Friday?'), said('Theo says Friday works.')) // left in the old terminal
    // the watchdog restarted the session before the guard looked (a fallback): a new chat, then the hand-over
    r.startSession()
    assert.equal(await r.bridge.lostReplyTick(), null, 'not in the live chat yet: waits for the hand-over')
    const cursor = r.bridge.store.lastSeq()
    const hand = await r.bridge.recovered({ upToSeq: cursor, reason: 'Claude moved this session to another model', tell: false, key: 'k1' })
    assert.equal(hand.handed, 1)
    const recov = (await r.events()).filter(e => e.kind === 'recovered').at(-1)
    r.write(userPrompt(`<channel source="whatsapp" kind="recovered">\n${renderRecovered(recov.payload)}\n</channel>`), said('Theo said Friday at 6 works for him.'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(await r.bridge.lostReplyTick(), null)
    const theo = r.texts().filter(x => /Theo/.test(x))
    assert.deepEqual(theo, ['Theo said Friday at 6 works for him.'], 'the fresh turn\'s words, once; never the old session\'s')
  } finally { await r.bridge.stop() }
})

test('messages from before the guard was switched on are never answered by it; a can\'t-tell session (null) never triggers anything', async () => {
  const r = await rig()
  try {
    await r.send('O1', 'Done?')
    r.write(hisMessage('O1', 'Done?'), said('Nothing is running.'))
    r.bridge.store.setMeta('lost_reply_since', String(Date.now() + 1000)) // as if the guard started after this message
    const n = r.texts().length
    assert.equal(await r.bridge.lostReplyTick(), null)
    r.bridge.store.setMeta('lost_reply_since', '1')
    r.s.turn = null
    assert.equal(await r.bridge.lostReplyTick(), null)
    assert.equal(r.texts().length, n)
  } finally { await r.bridge.stop() }
})

test('his own name in words with no "you" is a note about him, not to him: a nudge (the session calls him by name in its notes)', async () => {
  const r = await rig()
  try {
    ;(r.sock.user as any).name = 'Maya Rao'
    await r.send('N1', 'cheapest iphone?')
    r.write(hisMessage('N1', 'cheapest iphone?'), said("Maya's iPhone question: the cheapest is 2,39,609 at Croma."))
    const n = r.texts().length
    assert.equal((await r.bridge.lostReplyTick())?.do, 'nudge')
    assert.equal(r.texts().length, n)
  } finally { await r.bridge.stop() }
})

test('only the live session\'s own chat file is read: another chat in the folder that mentions his message is never sent from', async () => {
  const r = await rig()
  try {
    await r.send('X1', 'what is on today?')
    // some other chat in the session's folder (the person opened Claude there by hand) has his message and words
    appendFileSync(join(r.chats, `${randomUUID()}.jsonl`), [hisMessage('X1', 'what is on today?'), said('A dentist at 4 pm.')].join('\n') + '\n')
    const n = r.texts().length
    assert.equal(await r.bridge.lostReplyTick(), null)
    assert.equal(r.texts().length, n)
  } finally { await r.bridge.stop() }
})

test('with the quick talker switched off (no turnRunning), the guard still reads turns through its own reader', async () => {
  const dir = tmp()
  const chats = tmp()
  const chat = randomUUID()
  let turn: boolean | null = false
  const b = await startBridge({ dir, deps: { timings: FAST, thinkerTranscripts: chats, thinkerTurn: async () => turn } })
  try {
    writeFileSync(join(dir, 'session-chat.json'), JSON.stringify({ sessionId: chat, at: Date.now() }))
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('Z1', 'is the cab booked?')] })
    await until(() => (b.bridge.store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind='message'").get() as any).n === 1)
    writeFileSync(join(chats, `${chat}.jsonl`), [hisMessage('Z1', 'is the cab booked?'), said('Yes, 8:15 am, driver Ravi.')].join('\n') + '\n')
    turn = true
    assert.equal(await b.bridge.lostReplyTick(), null, 'mid-turn: waits')
    turn = false
    assert.equal((await b.bridge.lostReplyTick())?.do, 'send')
    assert.ok(b.sock.toSelf().some(m => /Yes, 8:15 am, driver Ravi\./.test(m.content.text)))
  } finally { await b.bridge.stop() }
})

// ---- the fresh review's findings (17 Dec 2026), each with the story that showed it --------------------------------

test('review 1: a send check put up for his next message stays the last thing he sees; the older answer goes after he says yes, and his yes still sends the check', async () => {
  const r = await rig()
  try {
    await r.send('V1', "what's Lena's birthday?")
    r.write(hisMessage('V1', "what's Lena's birthday?"), said("Lena's birthday is on 4 March."))
    await r.send('V2', 'tell Lena happy birthday')
    r.write(hisMessage('V2', 'tell Lena happy birthday')) // the session got it, then put up the check
    await new Promise(res => setTimeout(res, 5))
    const d = await r.http('POST', '/drafts', { items: [{ to: 'Lena Ortiz', messages: ['Happy birthday!'] }] })
    assert.equal(d.status, 200, JSON.stringify(d.body))
    const sc = tool('mcp__whatsapp__send_check', { items: [] })
    r.write(sc.line, result(sc.id, 'shown to him'))
    const n = r.texts().length
    assert.deepEqual(await r.bridge.lostReplyTick(), { do: 'wait', why: 'a bridge question waits for their answer' })
    assert.equal(r.texts().length, n, 'nothing under the send check')
    r.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('V3', 'yes', { ts: Math.floor(Date.now() / 1000) + 2 })] })
    await until(() => r.sock.toOthers().length > 0)
    assert.deepEqual(r.sock.toOthers().map((s: any) => s.content.text), ['Happy birthday!'], 'his yes still sent the check')
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(r.texts().at(-1), "Lena's birthday is on 4 March.", 'the older answer goes once the check is answered')
  } finally { await r.bridge.stop() }
})

test('review 2: the guard\'s answer to an older message does not hide a later one: still unanswered for the restart and the 10-minute note', async () => {
  const r = await rig()
  try {
    await r.send('L1', 'is the cab booked?')
    r.write(hisMessage('L1', 'is the cab booked?'), said('Yes, 8:15 am.'))
    await r.send('L2', 'and the hotel?')
    r.write(hisMessage('L2', 'and the hotel?'), apiError("You've hit your weekly limit · resets 11:30am"))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    const un = queueState(r.bridge.store.db, null).unanswered.map(u => u.id)
    assert.deepEqual(un, ['L2'], 'the cab answer covers the cab question only')
  } finally { await r.bridge.stop() }
})

test('review 3: a turn cut short (a steer, "stop") is judged with the next turn: its opening line never goes; words before a command are never the answer', async () => {
  const r = await rig()
  try {
    await r.send('C1', 'am I free at 3?')
    const bash = tool('Bash', { command: 'icalbuddy eventsToday' })
    r.write(hisMessage('C1', 'am I free at 3?'), said('Let me check the calendar.'), bash.line, userPrompt('[Request interrupted by user for tool use]'))
    await r.send('C2', 'and at 5?')
    const rep = tool('mcp__whatsapp__reply', { text: 'Free at 3, busy at 5.' })
    r.write(userPrompt(`<channel source="whatsapp" message_id="C2" ts="${ts()}">\nand at 5?\n\n[bridge: he sent this while you were mid-turn, as a change to that work, so your turn was interrupted to give it to you now.]\n</channel>`), rep.line, result(rep.id, 'sent (1 message)'))
    const n = r.texts().length
    await r.bridge.lostReplyTick()
    await r.bridge.lostReplyTick()
    assert.equal(r.texts().length, n, 'nothing extra: the next turn answered both')
    assert.ok(!r.texts().some(x => /Let me check the calendar/.test(x)))
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, 0)
    // a turn that ended on a command, with only a preamble before it: a nudge, never the preamble
    await r.send('C3', 'what about Friday?')
    const bash2 = tool('Bash', { command: 'icalbuddy eventsFrom:friday' })
    r.write(hisMessage('C3', 'what about Friday?'), said('Let me look.'), bash2.line, result(bash2.id, '10:00 dentist'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'nudge')
    assert.ok(!r.texts().some(x => /Let me look/.test(x)))
  } finally { await r.bridge.stop() }
})

test('review 4: a message whose prompt is far back (a photo read in its turn) is still found; one never found is not marked answered by a later prompt', async () => {
  const r = await rig()
  try {
    await r.send('G1', 'which shirt in this photo?')
    const read = tool('Read', { file_path: '/tmp/photo.jpg' })
    const big = row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: read.id, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'A'.repeat(4 * 1024 * 1024) } }] }] } })
    r.write(hisMessage('G1', 'which shirt in this photo?'), read.line, big, said('The blue one, on the left.'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(r.texts().at(-1), 'The blue one, on the left.')
    // G2 never reached this chat file (another session had it); G3, with other words, did: G2 stays open, not "merged"
    await r.send('G2', 'book the table for 8')
    await r.send('G3', 'and send me the menu')
    const rep = tool('mcp__whatsapp__reply', { text: 'Menu attached.' })
    r.write(hisMessage('G3', 'and send me the menu'), rep.line, result(rep.id, 'sent (1 message)'))
    await r.bridge.lostReplyTick()
    const lost = JSON.parse(r.bridge.store.getMeta('lost_reply') ?? '[]') as { id: string; did: string }[]
    assert.equal(lost.find(x => x.id === 'G2'), undefined, 'G2 not written off')
  } finally { await r.bridge.stop() }
})

test('review 5: more notes and errors stay in the terminal; a real answer to someone called Will still goes', () => {
  assert.equal(judgeWords('No action needed.'), 'silent')
  assert.equal(judgeWords('Nothing to add here.'), 'silent')
  assert.equal(judgeWords('No response required, he said thanks.'), 'silent')
  assert.equal(judgeWords('Checking Gmail for the invoice he asked about.'), 'nudge')
  assert.equal(judgeWords("Couldn't send: WhatsApp is reconnecting (HTTP 503)."), 'nudge')
  assert.equal(judgeWords('connect ECONNREFUSED 127.0.0.1:7777'), 'nudge')
  assert.equal(judgeWords('Here are the prices.\nError: the shop page did not load'), 'nudge')
  assert.equal(judgeWords('The cab will arrive at 8:15.', ['Will']), 'send', 'the word "will" is not his name')
  assert.equal(judgeWords('Will asked for the cab at 8:15.', ['Will']), 'nudge')
})

test('review 6: the 10-minute note counts as the guard\'s nudge: its turn\'s words go once, no second nudge', async () => {
  let now = Date.now()
  const r = await rig({ now: () => now })
  try {
    await r.send('Y1', 'did the invoice go?')
    now += 11 * 60_000 // the session's turn never showed up in the chat file; the no-answer rule notes it first
    await (r.bridge as any).boardTick()
    const note = (await r.events()).filter(e => e.kind === 'bridge_note').at(-1)
    assert.match(note.payload.summary, /^\[no answer reached him: Y1\] His message from/)
    r.write(bridgeNote(note.payload.summary), said('Yes, it went to Lena this morning.'))
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    assert.equal(r.texts().at(-1), 'Yes, it went to Lena this morning.')
    assert.equal(await r.bridge.lostReplyTick(), null)
    assert.equal((await r.events()).filter(e => e.kind === 'bridge_note').length, 1, 'one note in all')
  } finally { await r.bridge.stop() }
})

test('review 7: a job for a later message does not hold an older answer; a waiting gap line keeps waiting for its own answer; an unconfirmed send is never sent twice', async () => {
  const r = await rig()
  try {
    await r.send('J1', 'when is the dentist?')
    r.write(hisMessage('J1', 'when is the dentist?'), said('Friday at 10.'))
    await r.send('J2', 'sort my october photos')
    await r.http('POST', '/jobs', { action: 'start', title: 'October photos' })
    const js = tool('mcp__whatsapp__job_start', { title: 'October photos' })
    r.write(hisMessage('J2', 'sort my october photos'), js.line, result(js.id, 'job #1'))
    // a gap line waits to ride under the answer to J2
    ;(r.bridge as any).gapRide = { line: 'make a whatsapp voice call', timer: setTimeout(() => {}, 60_000), forId: 'J2' }
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send', 'the job is for J2, not J1')
    assert.equal(r.texts().at(-1), 'Friday at 10.', 'no gap line under the dentist answer')
    assert.ok((r.bridge as any).gapRide, 'the gap line still waits for its own answer')
    clearTimeout((r.bridge as any).gapRide.timer)
    ;(r.bridge as any).gapRide = null
    // WhatsApp does not confirm the send in time: marked sent (it may still arrive), the session told so, never twice
    await r.send('J3', 'and the gym?')
    r.write(hisMessage('J3', 'and the gym?'), said('The gym is open till 11.'))
    ;(r.bridge as any).sendTimeoutMs = 40
    r.sock.delayMs = 200
    assert.equal((await r.bridge.lostReplyTick())?.do, 'send')
    r.sock.delayMs = 0
    await new Promise(res => setTimeout(res, 300))
    assert.equal(await r.bridge.lostReplyTick(), null)
    assert.equal(r.texts().filter(x => x === 'The gym is open till 11.').length, 1, 'the late one landed; no second copy')
    await r.send('J4', 'ok')
    const msgs = (await r.events()).filter(e => e.kind === 'message')
    assert.match(msgs.at(-1).payload.notes.join('\n'), /WhatsApp did not confirm it; it may still arrive, so do not send it again/)
  } finally { await r.bridge.stop() }
})

test('review 7: what the guard did is kept by age, not by count: a busy day never forgets a send', async () => {
  let now = Date.now()
  const r = await rig({ now: () => now })
  try {
    const mark = (id: string, did: string) => (r.bridge as any).lostMark(id, did)
    mark('first', 'sent')
    for (let i = 0; i < 400; i++) mark(`m${i}`, 'silent')
    assert.equal((r.bridge as any).lostHandled().get('first'), 'sent')
    now += 8 * 3600_000
    mark('later', 'silent')
    assert.equal((r.bridge as any).lostHandled().get('first'), undefined, 'older than its 6-hour window: let go')
  } finally { await r.bridge.stop() }
})
