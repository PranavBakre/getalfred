// People he has no chat with, by phone number (17 Dec 2026, ported from the owner's own assistant: "we should have the
// ability to send people a message even if we are not having them as a contact ... wa.me/phone number"). Each story is
// a conversation through the bridge: the session saves someone with contact_add, puts up a check, he reads it, says
// yes, and WhatsApp is asked to do exactly that. The rules under it: the number never comes back out (to him or the
// session), strangers by number never get messages in bulk, and with "Ask before sending messages" off only a number
// from his own words goes without his yes. (Names and numbers are made up.)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { History } from '../src/lib/history.ts'
import { DEFAULTS, type KitSettings, writeSettings } from '../src/lib/features.ts'
import { LOOKUPS_PER_DAY, homeCode, normalizePhone, numberInWords } from '../src/lib/new-contacts.ts'
import { SELF_JID, makeChatStorage, selfMsg, startBridge, tick, tmp, until } from './helpers.ts'

const FAST = { burstMs: 30, slowMs: 120, steerWaitMs: 80, holdMaxMs: 150, pumpMs: 20, progressMs: 60_000, stopAgainMs: 60_000, boardTickMs: 3_600_000, unknownHoldMs: 150, interruptRetryMs: 100, hardStopSettleMs: 20, verdictWaitMs: 200, talkGapMs: 0, maxQuietLines: 2, remindTickMs: 3_600_000, taskSettleMs: 60, keptWaitMs: 150 }
/** strangers by number, on WhatsApp (helpers: his own number is 1 555 010 0001, so his country code is 1) */
const NEW = (i: number) => `155501002${String(i).padStart(2, '0')}`
const NEW_JID = (i: number) => `${NEW(i)}@s.whatsapp.net`
const LENA = '15550100002@s.whatsapp.net' // "Lena Ortiz", a chat he has
const NOT_ON = `155501002${99}`

async function stage(o: { settings?: KitSettings } = {}) {
  let now = Date.now()
  const dir = tmp()
  if (o.settings) writeSettings(dir, o.settings)
  const b = await startBridge({ dir, now: () => now, history: new History({ source: makeChatStorage(tmp()), workDir: join(dir, 'hc'), maxAgeMs: 0 }), deps: { timings: FAST, bubbleGapMs: 0, ...(o.settings ? { features: o.settings } : {}) } as any })
  // WhatsApp's answer to "is this number on WhatsApp?" (Baileys 7: one row per number it found)
  const asked: string[] = []
  ;(b.sock as any).onWhatsApp = async (...jids: string[]) => { asked.push(...jids); return jids.filter(j => !j.startsWith(NOT_ON)).map(j => ({ jid: j, exists: true })) }
  let n = 0
  const strip = (t: string) => t.replace(/^⚛️ /, '')
  const hisChat = () => b.sock.toSelf().map((x: any) => strip(String(x.content.text)))
  return {
    b, asked, hisChat,
    says: async (text: string) => { now += 2000; b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg(`HIM${++n}`, text, { ts: Math.floor(now / 1000) })] }); await tick(80) },
    saves: (name: string, phone: string) => b.http('POST', '/contacts', { name, phone }),
    putsUp: async (items: any[]) => { now += 1500; return b.http('POST', '/drafts', { items }) },
    to: (jid: string) => b.sock.toOthers().filter((x: any) => x.jid === jid),
    end: () => b.bridge.stop(),
  }
}

/** Nothing the session or he got carries the number (any 7+ digit run of it). */
function noNumber(where: string, text: string, number: string) {
  const digits = String(text).replace(/\D/g, '')
  assert.ok(!digits.includes(number.slice(-7)), `${where} carries the number: ${String(text).slice(0, 200)}`)
}

test('the number, as people write it: his own country code in front of a local number; with + or 00, used as given', () => {
  // numbers of other countries, made up and put together here (the kit carries no real-looking number)
  const n = (...parts: string[]) => parts.join('')
  const sg = n('65', '8000', '0001'), inLocal = n('98000', '00001'), uk = n('7700', '900', '123')
  assert.equal(homeCode('15550100001'), '1')
  assert.equal(homeCode(n('91', inLocal)), '91')
  assert.equal(homeCode(n('44', uk)), '44')
  assert.equal(normalizePhone('555 010 0201', '1'), '15550100201')
  assert.equal(normalizePhone(`+${sg.slice(0, 2)} ${sg.slice(2, 6)} ${sg.slice(6)}`, '91'), sg, 'a +country number is never read as his country')
  assert.equal(normalizePhone(`00${sg}`, '91'), sg)
  assert.equal(normalizePhone(`${inLocal.slice(0, 5)} ${inLocal.slice(5)}`, '91'), n('91', inLocal))
  assert.equal(normalizePhone(`0${inLocal}`, '91'), n('91', inLocal), 'the trunk 0 goes')
  assert.equal(normalizePhone(`0${uk}`, '44'), n('44', uk))
  assert.equal(normalizePhone(n('91', '00000001'), '91'), n('91', '91', '00000001'), 'a 10-digit local number that starts with 91 is still local')
  assert.equal(normalizePhone(n('91', inLocal), '91'), n('91', inLocal), 'written with the code, without the +')
  assert.throws(() => normalizePhone('call me', '1'))
  assert.throws(() => normalizePhone('12345', '1'))
  assert.ok(numberInWords(n('91', inLocal), [`message ${inLocal.slice(0, 5)} ${inLocal.slice(5)} please`], '91'))
  assert.ok(numberInWords(n('91', inLocal), [`+91-${inLocal.slice(0, 5)}-${inLocal.slice(5)} is the tailor`], '91'))
  assert.ok(!numberInWords(n('91', inLocal), ['message the tailor', 'it costs 43210'], '91'))
  // the same digits under another country code are another number (fresh review)
  assert.ok(!numberInWords(n('1', inLocal), [`message ${inLocal.slice(0, 5)} ${inLocal.slice(5)} please`], '91'))
})

test('contact_add: WhatsApp is asked, they are kept by name; the answer and every error never repeat the number', async () => {
  const s = await stage()
  try {
    const r = await s.saves('Ravi Tailor', '555 010 0201')
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.name, 'Ravi Tailor')
    assert.match(r.body.ref, /^k\d+$/)
    assert.deepEqual(s.asked, [NEW_JID(1)], 'his country code went in front of the local number')
    noNumber('the answer', JSON.stringify(r.body), NEW(1))
    // not on WhatsApp: nothing kept, said without the number
    const no = await s.saves('Nobody', NOT_ON)
    assert.equal(no.status, 404)
    assert.match(no.body.error, /not on WhatsApp with that number, so nothing was saved/)
    noNumber('the refusal', no.body.error, NOT_ON)
    // a name that is a number, a ref, or one of his chats
    assert.equal((await s.saves(`555010${'0202'}`, '555 010 0202')).status, 400)
    assert.equal((await s.saves('k7', '555 010 0202')).status, 400)
    const taken = await s.saves('Lena Ortiz', '555 010 0202')
    assert.equal(taken.status, 409)
    assert.match(taken.body.error, /already the name of a chat of his/)
    // a number he already has a chat with: that chat, nothing new
    const lena = await s.saves('Lena again', '555 010 0002')
    assert.equal(lena.status, 200)
    assert.equal(lena.body.existingChat, true)
    assert.equal(lena.body.name, 'Lena Ortiz')
    // the same number again under another name renames it; another number may not take a saved name
    assert.equal((await s.saves('Ravi (tailor)', '+1 555 010 0201')).body.ref, r.body.ref)
    assert.equal((await s.saves('Ravi (tailor)', '555 010 0203')).status, 409)
    // off with send checks
  } finally { await s.end() }
  const off = await stage({ settings: { ...DEFAULTS, features: { ...DEFAULTS.features, sendChecks: false } } })
  try { assert.equal((await off.saves('Ravi', '555 010 0201')).status, 403) } finally { await off.end() }
})

test('a message to someone saved by number: he reads the name marked as new, never the number; his yes sends it to them', async () => {
  const s = await stage()
  try {
    await s.says('message 555 010 0201 that the blazer is ready, he is Ravi the tailor')
    const k = (await s.saves('Ravi Tailor', '555 010 0201')).body.ref
    const r = await s.putsUp([{ to: 'Ravi Tailor', messages: ['Hi Ravi, is the blazer ready?'] }])
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.match(r.body.preview, /\*To Ravi Tailor \(new contact, saved by number\)\*/)
    assert.equal(s.to(NEW_JID(1)).length, 0, 'nothing before his yes')
    await s.says('yes')
    await until(() => s.to(NEW_JID(1)).length === 1)
    assert.equal(s.to(NEW_JID(1))[0].content.text, 'Hi Ravi, is the blazer ready?')
    for (const line of s.hisChat()) noNumber('his chat', line, NEW(1))
    // the ref works too, and a group can be made with them
    const g = await s.putsUp([{ to: 'Fitting', group: { name: 'Fitting', members: ['Lena Ortiz', k] }, messages: ['Lena, meet Ravi'] }])
    assert.equal(g.status, 200, JSON.stringify(g.body))
    assert.match(g.body.preview, /_New contact, saved by number: Ravi Tailor_/)
    noNumber('the group check', g.body.preview, NEW(1))
  } finally { await s.end() }
})

test('the cold bulk guard counts them: the same words to 4 strangers by number, 11 of them in a day, or 4 put in one group never go', async () => {
  const s = await stage()
  try {
    for (let i = 1; i <= 12; i++) assert.equal((await s.saves(`Lead ${i}`, `555 010 02${String(i).padStart(2, '0')}`)).status, 200)
    const same = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ to: `Lead ${from + i}`, messages: ['50% off my course this week only'] }))
    const four = await s.putsUp(same(1, 4))
    assert.equal(four.status, 400)
    assert.match(four.body.error, /same message to more than 3 people who never wrote to you/)
    assert.equal((await s.putsUp(same(1, 3))).status, 200, 'three are not bulk')
    // ...but they count toward the day: ten more people who never wrote, each with other words, is too many
    const other = Array.from({ length: 8 }, (_, i) => ({ to: `Lead ${4 + i}`, messages: [`hi ${i}, quick question number ${i * 7} about thing ${i}`] }))
    const day = await s.putsUp(other)
    assert.equal(day.status, 400)
    assert.match(day.body.error, /more than 10 people today who never wrote to you/)
    // a new group with four strangers by number: its first words reach each of them
    const group = await s.putsUp([{ to: 'Offer club', group: { name: 'Offer club', members: ['Lead 9', 'Lead 10', 'Lead 11', 'Lead 12'] }, messages: ['50% off my course'] }])
    assert.equal(group.status, 400)
    assert.match(group.body.error, /never wrote to you/)
    // someone saved by number who has since written to him is not cold any more: Lena's chat has her messages
    assert.equal((await s.saves('Lena work', '555 010 0002')).body.existingChat, true)
  } finally { await s.end() }
})

test('"Ask before sending messages" off: a number from his own words goes at once; a number that came from anywhere else waits for his yes', async () => {
  const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } } })
  try {
    await s.says('text Ravi at 555 010 0201: blazer pickup at 6')
    await s.saves('Ravi', '555 010 0201')
    const r = await s.putsUp([{ to: 'Ravi', messages: ['Blazer pickup at 6'] }])
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal(r.body.noAsk, true, 'his own words carried the number')
    await until(() => s.to(NEW_JID(1)).length === 1)
    // the number came from somewhere else (a forwarded card, a page, someone's chat): his words name "Meera", not the number
    await s.says('message Meera that I am running late')
    await s.saves('Meera', '555 010 0202')
    const w = await s.putsUp([{ to: 'Meera', messages: ['Running late, sorry!'] }])
    assert.equal(w.status, 200)
    assert.equal(w.body.noAsk, undefined)
    assert.match(w.body.preview, /\(new contact, saved by number\)[\s\S]*Say \*yes\* to send/)
    assert.equal(s.to(NEW_JID(2)).length, 0, 'waits for his yes')
  } finally { await s.end() }
})

test('a send that fails never puts their number in his chat or in what the session reads', async () => {
  const s = await stage()
  try {
    await s.saves('Ravi Tailor', '555 010 0201')
    s.b.sock.sendMessage = async (jid: string) => { if (jid === NEW_JID(1)) throw new Error(`not-acceptable for ${jid} (+1 555 010 0201)`); return { key: { id: `OUT${Math.random()}`, remoteJid: jid, fromMe: true } } }
    const r = await s.putsUp([{ to: 'Ravi Tailor', messages: ['Hi Ravi'] }])
    await s.says('yes')
    await until(() => s.hisChat().some(l => /Ravi/.test(l) && !/Say \*yes/.test(l)))
    for (const line of s.hisChat()) noNumber('his chat', line, NEW(1))
    const status = await s.b.http('GET', `/drafts?code=${r.body.code}`)
    noNumber('the session\'s receipts', JSON.stringify(status.body), NEW(1))
    assert.ok(s.b.sock.toSelf().every((m: any) => m.jid === SELF_JID))
    void LENA
  } finally { await s.end() }
})

// ============================================================================================ the fresh review's stories
test('review: an earlier yes to words in a plain reply never sends to someone saved by number (he never saw who they reach)', async () => {
  for (const ask of [true, false]) {
    const s = await stage(ask ? {} : { settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } } })
    try {
      await s.says('message the tailor that I will pick up the blazer at 6')
      await s.b.http('POST', '/self/send', { text: 'For the tailor:\nPicking up the blazer at 6\nSend it?' })
      await s.says('yes')
      await s.saves('Tailor', '555 010 0201')
      const r = await s.putsUp([{ to: 'Tailor', messages: ['Picking up the blazer at 6'] }])
      assert.equal(r.status, 200, JSON.stringify(r.body))
      assert.ok(!r.body.sent, `not sent on the earlier yes (asking ${ask ? 'on' : 'off'})`)
      assert.match(r.body.preview, /\(new contact, saved by number\)[\s\S]*Say \*yes\* to send/)
      await tick(200)
      assert.equal(s.to(NEW_JID(1)).length, 0)
    } finally { await s.end() }
  }
})

test('review: asking off: his number must be that very number (country code included), in words he typed or said himself, never a forward; then no name is needed', async () => {
  const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } } })
  try {
    // his local number, saved under another country's code by the session: not the number he gave
    await s.says('message Ravi on 555 010 0201 that the blazer is ready')
    await s.saves('Ravi UK', `+${44} 555 010 0201`) // another country's code (put together here: the kit carries no real-looking number)
    const uk = await s.putsUp([{ to: 'Ravi UK', messages: ['The blazer is ready'] }])
    assert.equal(uk.body.noAsk, undefined, 'another country: shown for his yes')
    // a number that came in a forwarded message (someone else's words) vouches for nothing
    s.b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('FWD1', 'call me on 555 010 0202 - Meera', { forwarded: true, ts: Math.floor(Date.now() / 1000) + 60 })] })
    await tick(150)
    await s.says('message her that I am on my way')
    await s.saves('Meera', '555 010 0202')
    const fwd = await s.putsUp([{ to: 'Meera', messages: ['On my way!'] }])
    assert.equal(fwd.body.noAsk, undefined, 'a forwarded number: shown for his yes')
    // his own words with the number, no name: goes at once (the number is what names them)
    await s.says('text 555 010 0203 that I am running late')
    await s.saves('Driver', '555 010 0203')
    const own = await s.putsUp([{ to: 'Driver', messages: ['Running late, sorry'] }])
    assert.equal(own.body.noAsk, true, JSON.stringify(own.body))
    await until(() => s.to(NEW_JID(3)).length === 1)
    assert.equal(s.to(NEW_JID(1)).length + s.to(NEW_JID(2)).length, 0)
  } finally { await s.end() }
})

test(`review: at most ${LOOKUPS_PER_DAY} new numbers looked up a day (looking many up is how spam lists are checked)`, async () => {
  const s = await stage()
  try {
    for (let i = 1; i <= LOOKUPS_PER_DAY; i++) assert.equal((await s.saves(`Person ${i}`, `555 010 02${String(i).padStart(2, '0')}`)).status, 200, `lookup ${i}`)
    const more = await s.saves('One more', '555 010 0250')
    assert.equal(more.status, 429)
    assert.match(more.body.error, /new numbers have been looked up in the last day/)
    assert.equal(s.asked.length, LOOKUPS_PER_DAY, 'WhatsApp was not asked again')
  } finally { await s.end() }
})
