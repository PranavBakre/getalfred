// A message he sends to an AI on WhatsApp (Muse, Meta AI: an address ending "@bot") is never an ask to Alfred.
// 16 Dec 2026: a friend asked Muse for iPhone prices and Alfred answered the same question in his "Message yourself".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeMessageNode } from '@whiskeysockets/baileys/lib/Utils/decode-wa-message.js'
import { BotSends, isAiBotJid, watchBotSends } from '../src/lib/ai-bots.ts'
import { decide } from '../src/lib/inbound.ts'
import { ME_LID, ME_PHONE, selfMsg, startBridge, tick } from './helpers.ts'

const ME_ID = `${ME_PHONE}:7@s.whatsapp.net`
const ME_LID_ID = `${ME_LID}:7@lid`
const BOT = '15550100777@bot'
const now = () => Math.floor(Date.now() / 1000)

/** a message his phone sent, as WhatsApp hands it to this linked Mac (from = his own phone, recipient = the chat) */
function phoneSent(id: string, recipient: string) {
  return { tag: 'message', attrs: { id, from: `${ME_PHONE}@s.whatsapp.net`, recipient, t: String(now()), type: 'text' }, content: [] }
}

test('the library files a message he sent to an AI bot under his OWN chat (why the guard is needed)', () => {
  const toBot = decodeMessageNode(phoneSent('B1', BOT), ME_ID, ME_LID_ID).fullMessage.key
  assert.equal(toBot.fromMe, true)
  assert.equal(toBot.remoteJid, `${ME_PHONE}@s.whatsapp.net`, 'filed under his own number, the bot is gone')
  // the same message to a person is filed under that person
  const toPerson = decodeMessageNode(phoneSent('P1', '15550100002@s.whatsapp.net'), ME_ID, ME_LID_ID).fullMessage.key
  assert.equal(toPerson.remoteJid, '15550100002@s.whatsapp.net')
  // so without the guard it reads as his own self-chat ask
  const ctx = { me: { phone: ME_PHONE, lid: ME_LID }, isEcho: () => false, selfPrefix: '⚛️ ', notBefore: 0 }
  assert.equal(decide({ key: toBot, messageTimestamp: now(), message: { conversation: 'iphone 18 pro max 1tb price?' } }, ctx).accept, true)
  assert.equal((decide({ key: toBot, messageTimestamp: now(), message: { conversation: 'iphone 18 pro max 1tb price?' } },
    { ...ctx, isToBot: id => id === 'B1' }) as any).reason, 'to_ai_bot')
})

test('only addresses ending @bot count as AI bots', () => {
  assert.equal(isAiBotJid(BOT), true)
  assert.equal(isAiBotJid('15550100778@bot'), true)
  for (const j of ['15550100002@s.whatsapp.net', '123@lid', '120363@g.us', 'status@broadcast', undefined, 42]) assert.equal(isAiBotJid(j), false)
})

test('noted ids are kept six hours (a phone may re-send the message an hour later), then forgotten', () => {
  let t = 1_000_000
  const s = new BotSends(() => t)
  s.note('A')
  assert.equal(s.has('A'), true)
  assert.equal(s.has('B'), false)
  t += 61 * 60_000
  assert.equal(s.has('A'), true, 'still known after an hour')
  t += 5 * 3600_000
  assert.equal(s.has('A'), false)
})

test('a raw socket with no way to listen is reported, never a crash', () => {
  assert.equal(watchBotSends(undefined, new BotSends()), false)
  assert.equal(watchBotSends({} as any, new BotSends()), false)
})

test('bridge: his message to Muse never reaches the assistant; his own self-chat message still does', async () => {
  const { bridge, sock, http } = await startBridge()
  try {
    const voice = phoneSent('MUSE1', BOT)
    const key = decodeMessageNode(voice, ME_ID, ME_LID_ID).fullMessage.key
    // Baileys: the raw stanza first ('CB:message'), the decoded message after its decrypt
    sock.emitRaw('CB:message', voice)
    sock.emit('messages.upsert', { type: 'notify', messages: [{ key, messageTimestamp: now(), message: { conversation: 'best price for iphone 18 pro max 1tb?' } }] })
    sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('MINE1', 'what time is my train?')] })
    await tick(30)
    const r = await http('GET', '/events?after=0&wait=0')
    assert.deepEqual(r.body.events.map((e: any) => e.payload.text), ['what time is my train?'])
    assert.ok(!sock.sent.some(s => s.content.react?.key?.id === 'MUSE1'), 'no reaction on the message to Muse')
    // a message to a person, sent from his phone, is still not his ask either (as before)
    const toPerson = decodeMessageNode(phoneSent('P2', '15550100002@s.whatsapp.net'), ME_ID, ME_LID_ID)
    sock.emitRaw('CB:message', phoneSent('P2', '15550100002@s.whatsapp.net'))
    sock.emit('messages.upsert', { type: 'notify', messages: [{ key: toPerson.fullMessage.key, messageTimestamp: now(), message: { conversation: 'hey' } }] })
    await tick(30)
    assert.equal((await http('GET', '/events?after=0&wait=0')).body.events.length, 1)
  } finally { await bridge.stop() }
})
