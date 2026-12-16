// Everything WhatsApp does, on his one yes (16 Dec 2026, ported from the owner's own assistant: "you should have the
// ability to do everything that I can do on WhatsApp"). Each story is a whole conversation through the bridge: what
// the session puts up, what he reads (the file itself first), what he says, and what WhatsApp was asked to do. The
// rules under all of it: nothing reaches anyone or changes his WhatsApp without his yes to exactly what he was shown
// (or his own fresh ask, when he switched off "Ask before sending messages"), and messages in bulk to people who never
// wrote to him never go, whatever the way. (Names, numbers and groups are made up.)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { History } from '../src/lib/history.ts'
import { DEFAULTS, type KitSettings, writeSettings } from '../src/lib/features.ts'
import { refusedPath } from '../src/lib/wa-files.ts'
import { buildItems } from '../src/lib/drafts.ts'
import { APPLE, SELF_JID, makeChatStorage, selfMsg, startBridge, tick, tmp, until } from './helpers.ts'

const FAST = { burstMs: 30, slowMs: 120, steerWaitMs: 80, holdMaxMs: 150, pumpMs: 20, progressMs: 60_000, stopAgainMs: 60_000, boardTickMs: 3_600_000, unknownHoldMs: 150, interruptRetryMs: 100, hardStopSettleMs: 20, verdictWaitMs: 200, talkGapMs: 0, maxQuietLines: 2, remindTickMs: 3_600_000, taskSettleMs: 60, keptWaitMs: 150 }
const BOOK_CLUB = '120363000000001@g.us'
const LENA = '15550100002@s.whatsapp.net' // "Lena Ortiz": she writes to him
const MAYA = '15550100010@s.whatsapp.net' // "Maya mobile": she writes to him
const lead = (i: number) => `1555020${String(i).padStart(4, '0')}@s.whatsapp.net` // "Lead A".. : people who never wrote to him
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1200, 7)])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4, 1), Buffer.from('WEBP'), Buffer.alloc(300, 3)])

function chatsFile(): string {
  const src = makeChatStorage(tmp())
  const db = new DatabaseSync(src)
  const t = Date.now() / 1000 - APPLE
  const chat = db.prepare('INSERT INTO ZWACHATSESSION VALUES (?,?,?,?,?,?,?,?,?,?)')
  const msg = db.prepare('INSERT INTO ZWAMESSAGE VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  chat.run(10, 0, 0, 0, 0, t - 500, MAYA, 'see you there', 'Maya mobile', null)
  msg.run(50, 0, 0, 10, null, null, t - 600, MAYA, null, 'MAYA-1', 'see you there')
  msg.run(51, 1, 0, 10, null, null, t - 500, null, null, 'MAYA-2', 'great, 7 it is') // his own, 500 s ago (editable)
  msg.run(52, 1, 0, 10, null, null, t - 3 * 86_400, null, null, 'MAYA-0', 'old plan') // his own, three days ago
  for (let i = 0; i < 6; i++) {
    chat.run(20 + i, 0, 0, 0, 0, t - 1000 - i, lead(i), '', `Lead ${String.fromCharCode(65 + i)}`, null)
    msg.run(60 + i, 1, 0, 20 + i, null, null, t - 300, null, null, `LEAD-${i}`, `hi ${String.fromCharCode(65 + i)}, quick question`) // his own opener (they never answered)
  }
  db.close()
  return src
}

async function stage(o: { settings?: KitSettings; sessionHome?: string } = {}) {
  let now = Date.now()
  const dir = tmp()
  if (o.settings) writeSettings(dir, o.settings)
  const b = await startBridge({ dir, now: () => now, history: new History({ source: chatsFile(), workDir: join(dir, 'hc'), maxAgeMs: 0 }), deps: { timings: FAST, bubbleGapMs: 0, ...(o.settings ? { features: o.settings } : {}), ...(o.sessionHome ? { sessionHome: o.sessionHome } : {}) } as any })
  let n = 0
  const strip = (t: string) => t.replace(/^⚛️ /, '')
  const hisChat = () => b.sock.toSelf().map((x: any) => strip(String(x.content.text)))
  /** what landed in his own chat that is not words: the files he was shown */
  const filesShown = () => b.sock.sent.filter((x: any) => x.jid === SELF_JID && !x.content.text && !x.content.react)
  const me = {
    says: async (text: string, quotedId?: string) => { now += 2000; b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg(`HIM${++n}`, text, { ts: Math.floor(now / 1000), ...(quotedId ? { quotedId } : {}) })] }); await tick(80) },
    reads: hisChat,
    lastReads: () => hisChat().at(-1) ?? '',
  }
  const assistant = {
    putsUp: async (items: any[], more: any = {}) => { now += 1500; const r = await b.http('POST', '/drafts', { items, ...more }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body },
    triesToPutUp: async (items: any[], more: any = {}) => { now += 1500; return b.http('POST', '/drafts', { items, ...more }) },
    reads: async (what: string, args: any = {}) => b.http('GET', `/wa/read?what=${encodeURIComponent(what)}&args=${encodeURIComponent(JSON.stringify(args))}`),
  }
  /** calls made to WhatsApp functions the test plays (each records what it was asked) */
  const calls: { fn: string; args: any[] }[] = []
  const plays = (fn: string, answer: (...a: any[]) => any = () => undefined) => { (b.sock as any)[fn] = async (...a: any[]) => { calls.push({ fn, args: a }); return answer(...a) } }
  return { b, dir, me, assistant, calls, plays, filesShown, to: (jid: string) => b.sock.toOthers().filter((x: any) => x.jid === jid), clock: { passes: (ms: number) => { now += ms } }, end: () => b.bridge.stop() }
}

// ============================================================================================ messages of other kinds
test('a poll in a group: he reads the question and every option in full, says yes once, and WhatsApp gets exactly that poll', async () => {
  const s = await stage()
  try {
    const r = await s.assistant.putsUp([{ to: 'Book Club', action: 'poll', question: 'Dinner on Friday or Saturday?', options: ['Friday', 'Saturday', "Can't make it"] }])
    assert.match(r.preview, /📊 Poll in the group Book Club: "Dinner on Friday or Saturday\?" \(Friday \/ Saturday \/ Can't make it\), one answer each/)
    assert.match(r.preview, /Say \*yes\* to do it\./)
    assert.equal(s.to(BOOK_CLUB).length, 0, 'nothing before his yes')
    await s.me.says('yes')
    await until(() => s.to(BOOK_CLUB).length === 1)
    assert.deepEqual(s.to(BOOK_CLUB)[0].content.poll, { name: 'Dinner on Friday or Saturday?', values: ['Friday', 'Saturday', "Can't make it"], selectableCount: 1 })
    await until(() => /Done ✓/.test(s.me.lastReads()))
    assert.match(s.me.lastReads(), /^📤 Done ✓ 📊 Poll in the group Book Club/)
    // a poll needs 2 to 12 different options; an unknown action names the ones there are
    assert.match((await s.assistant.triesToPutUp([{ to: 'Book Club', action: 'poll', question: 'x?', options: ['one'] }])).body.error, /2 to 12 options/)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Book Club', action: 'make_coffee' }])).body.error, /not an action I know: .*poll/)
    // an action goes in an item of its own (its fields can't carry a message along unseen)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Book Club', action: 'poll', question: 'q?', options: ['a', 'b'], messages: ['hi'] }])).body.error, /item of its own/)
  } finally { await s.end() }
})

test('a location, an event and a contact card: each one plain line, done on one yes in the order shown', async () => {
  const s = await stage()
  try {
    const r = await s.assistant.putsUp([
      { to: 'Lena Ortiz', action: 'location', latitude: 12.9716, longitude: 77.5946, name: 'The Bookshop' },
      { to: 'Book Club', action: 'event', name: 'Book swap', start: '2026-12-20T18:00:00+05:30', place: 'The Bookshop' },
      { to: 'Lena Ortiz', action: 'contact_card', contacts: ['Maya mobile'] },
    ])
    assert.match(r.preview, /3 things to do/)
    assert.match(r.preview, /📍 To Lena Ortiz: a location, "The Bookshop" at 12\.97160, 77\.59460/)
    assert.match(r.preview, /📅 Event in the group Book Club: "Book swap", .+, at The Bookshop/)
    assert.match(r.preview, /📇 To Lena Ortiz: the contact card of Maya mobile/)
    assert.doesNotMatch(r.preview, /15550100010/, 'the number in the card is never shown')
    await s.me.says('yes')
    await until(() => s.to(LENA).length === 2 && s.to(BOOK_CLUB).length === 1)
    assert.equal(s.to(LENA)[0].content.location.degreesLatitude, 12.9716)
    assert.equal(s.to(BOOK_CLUB)[0].content.event.name, 'Book swap')
    assert.match(s.to(LENA)[1].content.contacts.contacts[0].vcard, /waid=15550100010:\+15550100010/)
    // an event's time needs its offset (never guessed)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Book Club', action: 'event', name: 'x', start: '2026-12-20 18:00' }])).body.error, /time with its offset/)
  } finally { await s.end() }
})

// ============================================================================================ files and forwards
test('one person, several things: the words, two files and a forward; he sees each file itself first, and one yes sends them in that order', async () => {
  const s = await stage()
  try {
    const dir = tmp()
    writeFileSync(join(dir, 'beach.jpg'), JPEG)
    writeFileSync(join(dir, 'plan.pdf'), Buffer.alloc(3000, 1))
    const r = await s.assistant.putsUp([{ to: 'Lena Ortiz', messages: ['here are both'], files: [join(dir, 'beach.jpg'), { path: join(dir, 'plan.pdf'), caption: 'v2' }], forward: ['m5'] }])
    assert.match(r.preview, /1 message \+ 2 files \+ 1 forward/)
    // the files themselves are in his chat before the words: a photo as a photo, the PDF as a document
    const shown = s.filesShown()
    assert.equal(shown.length, 2)
    assert.equal(shown[0].content.image.length, JPEG.length)
    assert.match(shown[0].content.caption, /📤 Photo for Lena Ortiz, waiting for your yes/)
    assert.equal(shown[1].content.fileName, 'plan.pdf')
    assert.equal(s.to(LENA).length, 0, 'nothing went yet')
    // swiping the photo itself with a yes works too
    await s.me.says('yes', shown[0].id)
    await until(() => s.to(LENA).length === 4)
    const [m, photo, pdf, fwd] = s.to(LENA)
    assert.equal(m.content.text, 'here are both', 'the words first')
    assert.equal(photo.content.image.length, JPEG.length)
    assert.equal(pdf.content.caption, 'v2')
    assert.equal(fwd.content.forward.key.id, 'G-2', 'then the forward')
    await until(() => /Done ✓|Sent/.test(s.me.lastReads()))
  } finally { await s.end() }
})

test('voice notes, stickers, GIFs and view once go as WhatsApp\'s own kinds; what WhatsApp shows no caption on is refused one', async () => {
  const s = await stage()
  try {
    const dir = tmp()
    writeFileSync(join(dir, 'note.ogg'), Buffer.alloc(900, 5))
    writeFileSync(join(dir, 'wave.webp'), WEBP)
    writeFileSync(join(dir, 'beach.jpg'), JPEG)
    writeFileSync(join(dir, 'clip.mp4'), Buffer.alloc(800, 4))
    const r = await s.assistant.putsUp([
      { to: 'Lena Ortiz', file: join(dir, 'note.ogg'), as: 'voice' },
      { to: 'Lena Ortiz', file: join(dir, 'wave.webp'), as: 'sticker' },
      { to: 'Lena Ortiz', file: join(dir, 'beach.jpg'), view_once: true },
      { to: 'Lena Ortiz', file: join(dir, 'clip.mp4'), as: 'gif' },
    ])
    assert.match(r.preview, /📎 note\.ogg \(1 KB\) · as a voice note/)
    assert.match(r.preview, /📎 wave\.webp \(1 KB\) · as a sticker/)
    assert.match(r.preview, /📎 beach\.jpg \(1 KB\) · view once/)
    // he can play the voice note before saying yes (shown as a voice note, never view once to him)
    assert.equal(s.filesShown()[0].content.ptt, true)
    assert.equal(s.filesShown()[2].content.viewOnce, undefined)
    await s.me.says('yes')
    await until(() => s.to(LENA).length === 4)
    const [voice, sticker, once, gif] = s.to(LENA).map((x: any) => x.content)
    assert.equal(voice.ptt, true)
    assert.equal(voice.mimetype, 'audio/ogg; codecs=opus')
    assert.ok(sticker.sticker)
    assert.equal(once.viewOnce, true)
    assert.equal(gif.gifPlayback, true)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Lena Ortiz', file: join(dir, 'note.ogg'), as: 'voice', caption: 'listen' }])).body.error, /cannot carry a caption/)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Lena Ortiz', file: join(dir, 'beach.jpg'), as: 'sticker' }])).body.error, /must be a \.webp/)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Lena Ortiz', file: join(dir, 'clip.mp4'), view_once: true, as: 'gif' }])).body.error, /view once works for a photo, a video or a voice note/)
  } finally { await s.end() }
})

test('logins, keys, hidden folders and the Library are never attached; the session\'s own folder may send what it saved, never its settings', async () => {
  const appHome = join(tmp(), '.alfred', 'home')
  mkdirSync(join(appHome, '.claude'), { recursive: true })
  mkdirSync(join(appHome, 'out'), { recursive: true })
  writeFileSync(join(appHome, 'out', 'report.csv'), 'a,b\n1,2\n')
  writeFileSync(join(appHome, '.claude', 'settings.json'), '{}')
  const s = await stage({ sessionHome: appHome })
  try {
    const dir = tmp()
    mkdirSync(join(dir, '.ssh'))
    writeFileSync(join(dir, '.ssh', 'id_ed25519'), 'KEY')
    writeFileSync(join(dir, 'secrets.json'), '{}')
    writeFileSync(join(dir, 'my-api_key.txt'), 'k')
    writeFileSync(join(dir, 'notes.db'), 'db')
    for (const [f, why] of [[join(dir, '.ssh', 'id_ed25519'), /hidden folder/], [join(dir, 'secrets.json'), /key, a password store/], [join(dir, 'my-api_key.txt'), /key/], [join(dir, 'notes.db'), /database/], [join(appHome, '.claude', 'settings.json'), /hidden folder/]] as const) {
      const r = await s.assistant.triesToPutUp([{ to: 'Lena Ortiz', file: f }])
      assert.equal(r.status, 403, f)
      assert.match(r.body.error, why, f)
    }
    // a harmless-looking link to a key is refused too (checked with links followed)
    const { symlinkSync } = await import('node:fs')
    symlinkSync(join(dir, '.ssh', 'id_ed25519'), join(dir, 'holiday.jpg'))
    assert.equal((await s.assistant.triesToPutUp([{ to: 'Lena Ortiz', file: join(dir, 'holiday.jpg') }])).status, 403)
    // what the session saved in its own folder goes (its folder is hidden by design)
    const ok = await s.assistant.putsUp([{ to: 'Lena Ortiz', file: join(appHome, 'out', 'report.csv') }])
    assert.match(ok.preview, /📎 report\.csv/)
    assert.equal(s.to(LENA).length, 0)
  } finally { await s.end() }
  // the Library folder (keychains, mail, messages), but iCloud Drive and the cloud folders are his documents
  const ctx = { home: '/Users/someone', stateDirs: ['/Users/someone/.alfred/state'], allow: ['/Users/someone/.alfred/state/media'], roots: ['/Users/someone/.alfred/home'] }
  assert.match(refusedPath('/Users/someone/Library/Messages/chat.png', ctx)!, /Library/)
  assert.match(refusedPath('/System/Volumes/Data/Users/someone/Library/Mail/x.pdf', ctx)!, /Library/)
  assert.equal(refusedPath('/Users/someone/Library/Mobile Documents/com~apple~CloudDocs/Trip.pdf', ctx), null)
  assert.equal(refusedPath('/Users/someone/Library/CloudStorage/GoogleDrive-someone/plan.pdf', ctx), null)
  assert.match(refusedPath('/Users/someone/.alfred/state/token', ctx)!, /Alfred's own folder/)
  assert.equal(refusedPath('/Users/someone/.alfred/state/media/image_1.jpg', ctx), null)
  assert.equal(refusedPath('/Users/someone/.alfred/home/out/a.csv', ctx), null)
  assert.match(refusedPath('/Users/someone/.alfred/home-not/a.csv', ctx)!, /hidden/)
})

test('he says yes to the bytes he saw: a copy that changed after the check is not sent, and he is told so', async () => {
  const s = await stage()
  try {
    const dir = tmp()
    writeFileSync(join(dir, 'menu.pdf'), Buffer.alloc(2000, 1))
    await s.assistant.putsUp([{ to: 'Lena Ortiz', file: join(dir, 'menu.pdf') }])
    // the bridge's own copy is changed behind its back (same size, other bytes)
    const outbox = join(s.dir, 'outbox')
    const sub = readdirSync(outbox)[0]!
    writeFileSync(join(outbox, sub, 'menu.pdf'), Buffer.alloc(2000, 9))
    await s.me.says('yes')
    await until(() => /NOT|not sent/i.test(s.me.lastReads()))
    assert.equal(s.to(LENA).length, 0, 'nothing went')
    assert.match(s.me.lastReads(), /does not match what you saw/)
  } finally { await s.end() }
})

test('a yes that lands while a check\'s file is still arriving approves nothing', async () => {
  const s = await stage()
  let release: () => void = () => {}
  try {
    const dir = tmp()
    writeFileSync(join(dir, 'big.pdf'), Buffer.alloc(4000, 1))
    // the file takes a while to reach his chat
    const send = s.b.sock.sendMessage.bind(s.b.sock)
    const gate = new Promise<void>(r => { release = r });
    (s.b.sock as any).sendMessage = async (jid: string, content: any, opts?: any) => { if (jid === SELF_JID && content.document) await gate; return send(jid, content, opts) }
    const put = s.b.http('POST', '/drafts', { items: [{ to: 'Lena Ortiz', messages: ['the deck'] }, { to: 'Lena Ortiz', file: join(dir, 'big.pdf') }] })
    await until(() => !!(s.b.bridge as any).showingFiles)
    await s.me.says('yes')
    await until(() => /still arriving/.test(s.me.lastReads()))
    release()
    assert.equal((await put).status, 200)
    await tick(100)
    assert.equal(s.to(LENA).length, 0, 'his early yes sent nothing')
    assert.equal(s.b.bridge.store.pendingDrafts().length, 1, 'the check waits for a yes he gives after reading it')
  } finally { release(); await s.end() }
})

// ============================================================================================ the cold bulk guard
test('messages in bulk to people who never wrote: no new way gets around it (forwards, files, polls, contact cards, a status)', async () => {
  const s = await stage()
  try {
    const dir = tmp()
    writeFileSync(join(dir, 'offer.pdf'), Buffer.alloc(1500, 2))
    const four = ['Lead A', 'Lead B', 'Lead C', 'Lead D']
    const tries: [string, any[]][] = [
      ['forwards', four.map(to => ({ to, forward: 'm5' }))],
      ['files', four.map(to => ({ to, file: join(dir, 'offer.pdf') }))],
      ['polls', four.map(to => ({ to, action: 'poll', question: 'Want 50% off my course?', options: ['Yes', 'No'] }))],
      ['contact cards', four.map(to => ({ to, action: 'contact_card', contacts: ['Maya mobile'] }))],
      ['a status', [{ action: 'status', text: 'My course is 50% off this week', audience: four }]],
    ]
    for (const [what, items] of tries) {
      const r = await s.assistant.triesToPutUp(items)
      assert.equal(r.status, 400, what)
      assert.match(r.body.error, /never wrote to you/, what)
    }
    assert.equal(s.b.bridge.store.pendingDrafts().length, 0, 'nothing was put up')
    // three are not bulk, and a poll in a group is never counted (as group messages never are)
    assert.equal((await s.assistant.triesToPutUp(four.slice(0, 3).map(to => ({ to, forward: 'm5' })))).status, 200)
    assert.equal((await s.assistant.triesToPutUp([{ to: 'Book Club', action: 'poll', question: 'Want 50% off my course?', options: ['Yes', 'No'] }])).status, 200)
    // ...but they count toward the day: the same forward to a fourth one now is refused
    assert.equal((await s.assistant.triesToPutUp([{ to: 'Lead E', forward: 'm5' }])).status, 400)
  } finally { await s.end() }
})

// ============================================================================================ his rules
test('"Ask before sending messages" off: an action he asked for goes at once, his own profile too; one for a chat he never named still waits', async () => {
  const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } } })
  s.plays('updateProfileStatus')
  try {
    await s.me.says('make a poll in book club: friday or saturday')
    const r = await s.assistant.putsUp([{ to: 'Book Club', action: 'poll', question: 'Friday or Saturday?', options: ['Friday', 'Saturday'] }])
    assert.equal(r.noAsk, true)
    await until(() => s.to(BOOK_CLUB).length === 1)
    assert.ok(!s.me.reads().some(t => /Say \*yes/.test(t)), 'never asked for a yes')
    await s.me.says('change my about line to: at the beach till monday')
    const a = await s.assistant.putsUp([{ action: 'profile_about', text: 'At the beach till Monday' }])
    assert.equal(a.noAsk, true, 'his own profile: nobody to name, his fresh ask is enough')
    await until(() => s.calls.length === 1)
    assert.deepEqual(s.calls[0], { fn: 'updateProfileStatus', args: ['At the beach till Monday'] })
    // a chat his words never named (Lead A): shown for his yes, as always
    const b = await s.assistant.putsUp([{ to: 'Lead A', action: 'location', latitude: 1, longitude: 2 }])
    assert.equal(b.noAsk, undefined)
    assert.match(b.preview, /Say \*yes\* to do it/)
    assert.equal(s.to(lead(0)).length, 0)
  } finally { await s.end() }
})

test('with asking off, what he did not ask for himself still waits (an EA sweep, a timed task, an agent): no message from him started the turn', async () => {
  const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } } })
  try {
    const r = await s.assistant.putsUp([{ to: 'Book Club', action: 'poll', question: 'Friday?', options: ['Yes', 'No'] }])
    assert.equal(r.noAsk, undefined)
    assert.match(r.preview, /Say \*yes\* to do it/)
    assert.equal(s.to(BOOK_CLUB).length, 0)
  } finally { await s.end() }
})

test('actions are put up only in his WhatsApp: a check from a Claude chat on the Mac can\'t carry one', async () => {
  const s = await stage()
  try {
    const r = await s.b.http('POST', '/terminal/phone', { items: [{ to: 'Book Club', action: 'poll', question: 'Friday?', options: ['Yes', 'No'] }] })
    assert.equal(r.status, 400)
    assert.match(r.body.error, /only from his WhatsApp/)
  } finally { await s.end() }
})

// ============================================================================================ his messages and chats
test('his own messages: edit within 15 minutes, delete for everyone within two days, star; someone else\'s can\'t be edited', async () => {
  const s = await stage()
  s.plays('star')
  try {
    const e = await s.assistant.putsUp([{ action: 'edit', message: 'm51', text: 'great, 7:30 it is' }])
    assert.match(e.preview, /📤 \*✏️ Edit your message to Maya mobile: "great, 7 it is" becomes:\*\n> great, 7:30 it is/)
    await s.me.says('yes')
    await until(() => s.to(MAYA).length === 1)
    assert.equal(s.to(MAYA)[0].content.text, 'great, 7:30 it is')
    assert.equal(s.to(MAYA)[0].content.edit.id, 'MAYA-2')
    assert.match((await s.assistant.triesToPutUp([{ action: 'edit', message: 'm50', text: 'x' }])).body.error, /only his own messages/)
    assert.match((await s.assistant.triesToPutUp([{ action: 'edit', message: 'm52', text: 'x' }])).body.error, /15 minutes/)
    assert.match((await s.assistant.triesToPutUp([{ action: 'delete', message: 'm52' }])).body.error, /about two days/)
    assert.match((await s.assistant.triesToPutUp([{ action: 'delete', message: 'm50' }])).body.error, /group he is an admin of/)
    await s.assistant.putsUp([{ action: 'star', message: 'm50' }])
    await s.me.says('yes')
    await until(() => s.calls.length === 1)
    assert.deepEqual(s.calls[0].args, [MAYA, [{ id: 'MAYA-1', fromMe: false }], true])
  } finally { await s.end() }
})

test('clearing a chat names its newest messages back to the newest one from them, the way WhatsApp needs it', async () => {
  const s = await stage()
  try {
    const r = await s.assistant.putsUp([{ to: 'Maya mobile', action: 'clear_chat' }])
    assert.match(r.preview, /🧹 Clear every message in the chat with Maya mobile \(on all your devices; it can't be undone\)/)
    await s.me.says('yes')
    await until(() => s.b.sock.chatMods.length === 1)
    const mod = s.b.sock.chatMods[0].mod
    assert.equal(mod.clear, true)
    assert.deepEqual(mod.lastMessages.map((m: any) => m.key.id), ['MAYA-1', 'MAYA-2'], 'from her newest message to his newest')
  } finally { await s.end() }
})

test('an action replaces only the same action waiting for the same chat: blocking Maya never drops the message waiting for her', async () => {
  const s = await stage()
  try {
    const m = await s.assistant.putsUp([{ to: 'Maya mobile', messages: ['see you at 7'] }])
    await s.assistant.putsUp([{ to: 'Maya mobile', action: 'block' }])
    assert.equal(s.b.bridge.store.getDraft(m.code)!.status, 'pending')
    const p1 = await s.assistant.putsUp([{ to: 'Book Club', action: 'poll', question: 'Friday?', options: ['Yes', 'No'] }])
    await s.assistant.putsUp([{ to: 'Book Club', action: 'poll', question: 'Friday or Saturday?', options: ['Friday', 'Saturday'] }])
    assert.equal(s.b.bridge.store.getDraft(p1.code)!.status, 'superseded', 'the corrected poll replaces the first')
  } finally { await s.end() }
})

test('mentions in a group message: written @Name, he sees who gets pinged, and WhatsApp gets the real mention', async () => {
  const s = await stage()
  try {
    const r = await s.assistant.putsUp([{ to: 'Book Club', messages: ['@Lena Ortiz can you bring the book?'], mentions: ['Lena Ortiz'] }])
    assert.match(r.preview, /_mentions Lena Ortiz_/)
    await s.me.says('yes')
    await until(() => s.to(BOOK_CLUB).length === 1)
    assert.equal(s.to(BOOK_CLUB)[0].content.text, '@15550100002 can you bring the book?')
    assert.deepEqual(s.to(BOOK_CLUB)[0].content.mentions, [LENA])
    assert.match((await s.assistant.triesToPutUp([{ to: 'Book Club', messages: ['hi all'], mentions: ['Lena Ortiz'] }])).body.error, /write @Lena Ortiz in the message/)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Book Club', messages: ['@Lena Ortiz hi'], mentions: ['Lena Ortiz'] }], { alternatives: [{ messages: ['hello'] }] })).body.error, /one wording/)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Lena Ortiz', messages: ['hi'], mention_all: true }])).body.error, /for a message to a group/)
  } finally { await s.end() }
})

// ============================================================================================ looking things up, statuses
test('whatsapp_read: his privacy and a group\'s settings in plain words, people by the names he knows them by, never a number', async () => {
  const s = await stage()
  s.plays('fetchPrivacySettings', () => ({ readreceipts: 'all', last: 'contacts', profile: 'none' }))
  try {
    const p = await s.assistant.reads('privacy')
    assert.equal(p.status, 200)
    assert.deepEqual(p.body, { readreceipts: 'everyone', last: 'my contacts', profile: 'nobody' })
    s.b.sock.groupInfo.set(BOOK_CLUB, { subject: 'Book Club', restrict: true, participants: [{ id: SELF_JID, admin: 'superadmin' }, { id: LENA, admin: 'admin' }, { id: '15550109999@s.whatsapp.net', admin: 'admin' }] })
    const g = await s.assistant.reads('group_info', { group: 'Book Club' })
    assert.equal(g.status, 200, JSON.stringify(g.body))
    assert.ok(g.body.admins.includes('Lena Ortiz'))
    assert.doesNotMatch(JSON.stringify(g.body), /15550109999/, 'someone not in his chats is never shown by number')
    assert.equal(g.body.onlyAdminsEditInfo, true)
    assert.match((await s.assistant.reads('make_coffee')).body.error, /not something I can look up: .*privacy/)
  } finally { await s.end() }
})

test('statuses: one Lena posts is kept (never handed to the session as his message), looked up by its ref, and his reply goes to her quoting it', async () => {
  const s = await stage()
  try {
    s.b.sock.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: 'status@broadcast', id: 'ST-1', fromMe: false, participant: LENA }, messageTimestamp: Math.floor(Date.now() / 1000), message: { imageMessage: { caption: 'sunset at the lake' } } }] })
    await tick(50)
    assert.equal((await s.b.http('GET', '/events?after=0&wait=0')).body.events.filter((e: any) => e.kind === 'message').length, 0, 'not a message to the session')
    const r = await s.assistant.reads('statuses')
    assert.equal(r.body.statuses.length, 1)
    assert.deepEqual({ from: r.body.statuses[0].from, kind: r.body.statuses[0].kind, text: r.body.statuses[0].text }, { from: 'Lena Ortiz', kind: 'image', text: 'sunset at the lake' })
    const ref = r.body.statuses[0].ref
    const c = await s.assistant.putsUp([{ action: 'status_reply', status: ref, text: 'gorgeous!' }])
    assert.match(c.preview, /\*💬 To Lena Ortiz, replying to their status "sunset at the lake":\*\n> gorgeous!/)
    await s.me.says('yes')
    await until(() => s.to(LENA).length === 1)
    assert.equal(s.to(LENA)[0].content.text, 'gorgeous!')
    assert.equal(s.to(LENA)[0].opts.quoted.key.remoteJid, 'status@broadcast')
    assert.equal(s.to(LENA)[0].opts.quoted.key.id, 'ST-1')
  } finally { await s.end() }
})

test('a status: he sees every person who gets it, and only those people (and he) get it', async () => {
  const s = await stage()
  try {
    const r = await s.assistant.putsUp([{ action: 'status', text: 'Back from the hills', audience: ['Lena Ortiz', 'Maya mobile'] }])
    assert.match(r.preview, /\*🟢 Status for 2 people: Lena Ortiz, Maya mobile:\*\n> Back from the hills/)
    await s.me.says('yes')
    await until(() => s.b.sock.sent.some((x: any) => x.jid === 'status@broadcast'))
    const st = s.b.sock.sent.find((x: any) => x.jid === 'status@broadcast')
    assert.deepEqual(st.opts.statusJidList.sort(), [LENA, MAYA, SELF_JID].sort())
    // a status posted from here can be deleted from here (its audience is known)
    const mine = (await s.assistant.reads('statuses')).body.statuses.find((x: any) => x.mine)
    assert.ok(mine, 'kept as his')
    const d = await s.assistant.putsUp([{ action: 'delete_status', status: mine.ref }])
    assert.match(d.preview, /Delete your status "Back from the hills" for the 2 people who got it/)
  } finally { await s.end() }
})

// ============================================================================================ the pieces, without the bridge
test('one item with several things becomes one item per thing, in the order they go; a caption must sit with its file', () => {
  const r: any = {
    resolveChat: (n: string) => ({ ref: 'c1', name: n, jid: LENA, isGroup: false }),
    messageKey: () => { throw new Error('no') }, unreadKeys: () => { throw new Error('no') },
  }
  const f = { path: '/x/a.pdf', name: 'a.pdf', size: 10, mtimeMs: 0, sha256: 'h', kind: 'document' }
  const files = new Map([['/x/a.pdf\u0000\u00000', f], ['/x/b.pdf\u0000\u00000', { ...f, path: '/x/b.pdf', name: 'b.pdf' }]])
  const items = buildItems([{ to: 'Lena', messages: ['hi'], files: ['/x/a.pdf', '/x/b.pdf'] }], r, { files })
  assert.deepEqual(items.map(i => i.kind), ['text', 'file', 'file'])
  assert.throws(() => buildItems([{ to: 'Lena', files: ['/x/a.pdf'], caption: 'loose' }], r, { files }), /caption goes with its file/)
  assert.throws(() => buildItems([{ to: 'Lena', files: Array(11).fill('/x/a.pdf') }], r, { files }), /at most 10/)
  assert.throws(() => buildItems([{ to: 'Lena', action: 'poll', question: 'q?', options: ['a', 'b'] }], r, { files }), /only from his WhatsApp/)
})

test('the rules file the session reads names every action field it needs, and CLAUDE.md points at it', () => {
  const side = readFileSync(new URL('../home/whatsapp-actions.template.md', import.meta.url), 'utf8')
  const md = readFileSync(new URL('../home/CLAUDE.template.md', import.meta.url), 'utf8')
  assert.match(md, /read `whatsapp-actions\.md` in this folder first/)
  for (const w of ['files:', 'forward', 'as', 'view_once', 'mentions', 'whatsapp_read', 'gap_report', 'never wrote']) assert.ok(side.includes(w), w)
})

// ============================================================================================ found by the fresh review
test('review: with asking off, an action goes at once only for a chat his words named, or his own account when he asked for that very thing', async () => {
  const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } } })
  s.plays('groupGetInviteInfo', () => ({ id: '120363999@g.us', subject: 'what is this link' }))
  s.plays('groupAcceptInvite')
  s.plays('updateLastSeenPrivacy')
  try {
    // "your" is not naming a status, and its audience was never named
    await s.me.says('thanks for your help earlier')
    const st = await s.assistant.putsUp([{ action: 'status', text: 'Selling my car', audience: ['Lena Ortiz', 'Maya mobile'] }])
    assert.equal(st.noAsk, undefined)
    assert.match(st.preview, /Say \*yes\* to do it/)
    // a group's name comes from whoever made the link: never "named" by his words
    await s.me.says("what's this link Maya sent?")
    const j = await s.assistant.putsUp([{ action: 'join_group', link: 'https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv' }])
    assert.equal(j.noAsk, undefined)
    // his own account, but his words asked for something else
    await s.me.says('what is the weather tomorrow')
    const p = await s.assistant.putsUp([{ action: 'privacy', setting: 'last_seen', value: 'everyone' }])
    assert.equal(p.noAsk, undefined)
    await tick(100)
    assert.deepEqual(s.calls.filter(c => c.fn !== 'groupGetInviteInfo'), [], 'nothing joined, posted or changed')
    assert.equal(s.b.sock.sent.filter((x: any) => x.jid === 'status@broadcast').length, 0)
  } finally { await s.end() }
})

test('review: "yes thank you" with two checks waiting never picks his privacy change by the word "you": he is asked which one', async () => {
  const s = await stage()
  s.plays('updateLastSeenPrivacy')
  try {
    await s.me.says('tell lena I am late, and let everyone see my last seen')
    await s.assistant.putsUp([{ to: 'Lena Ortiz', messages: ['running 10 min late'] }])
    await s.assistant.putsUp([{ action: 'privacy', setting: 'last_seen', value: 'everyone' }])
    await s.me.says('yes thank you')
    await until(() => /Which one/.test(s.me.lastReads()))
    assert.match(s.me.lastReads(), /Which one do I send\?/)
    assert.deepEqual(s.calls, [])
    assert.equal(s.to(LENA).length, 0)
  } finally { await s.end() }
})

test('review: a status for "everyone this week" goes to the people who have written to him, never refused as a campaign', async () => {
  const s = await stage()
  try {
    const r = await s.assistant.putsUp([{ action: 'status', text: 'Back in town!', audience: { recent_days: 7 } }])
    assert.match(r.preview, /everyone you chatted with in the last 7 days who has written to you \(3 people\)/)
    await s.me.says('yes')
    await until(() => s.b.sock.sent.some((x: any) => x.jid === 'status@broadcast'))
    const list = s.b.sock.sent.find((x: any) => x.jid === 'status@broadcast').opts.statusJidList as string[]
    assert.ok(list.includes(LENA) && list.includes(MAYA))
    assert.ok(!list.some(j => j.startsWith('1555020')), 'never the people he only ever wrote to')
  } finally { await s.end() }
})

test('review: editing his openers to people who never wrote into one pitch is bulk too; event times are dates that stay true', async () => {
  const s = await stage()
  try {
    const pitch = 'My course is 50% off this week, reply YES'
    const r = await s.assistant.triesToPutUp(['m60', 'm61', 'm62', 'm63'].map(message => ({ action: 'edit', message, text: pitch })))
    assert.equal(r.status, 400)
    assert.match(r.body.error, /never wrote to you/)
    const e = await s.assistant.putsUp([{ to: 'Book Club', action: 'event', name: 'Book swap', start: '2027-01-09T18:00:00+05:30' }])
    assert.doesNotMatch(e.preview, /tomorrow|today/)
    assert.match(e.preview, /9 Jan/)
    assert.match((await s.assistant.triesToPutUp([{ to: 'Book Club', action: 'event', name: 'x', start: '2027-02-30T18:00:00+05:30' }])).body.error, /real time/)
  } finally { await s.end() }
})

test('review: in a check with messages and actions he reads them in the order they happen', async () => {
  const s = await stage()
  try {
    const r = await s.assistant.putsUp([{ to: 'Maya mobile', action: 'block' }, { to: 'Maya mobile', messages: ['bye'] }])
    assert.ok(r.preview.indexOf('Block Maya mobile') < r.preview.indexOf('> bye'), r.preview)
    const r2 = await s.assistant.putsUp([{ to: 'Lena Ortiz', messages: ['see you'] }, { to: 'Lena Ortiz', action: 'star', message: 'm3' }])
    assert.ok(r2.preview.indexOf('> see you') < r2.preview.indexOf('Star'), r2.preview)
  } finally { await s.end() }
})

test('review: a mention in a chat with one person is only that person; "@Maya" is never a piece of "@Mayank"; a list that is not a list is a plain no', async () => {
  const s = await stage()
  try {
    assert.match((await s.assistant.triesToPutUp([{ to: 'Maya mobile', messages: ['@Lena Ortiz says hi'], mentions: ['Lena Ortiz'] }])).body.error, /only that person/)
    const { withMentions } = await import('../src/bridge.ts')
    assert.deepEqual(withMentions('@Mayank and @Maya, hi', [{ name: 'Maya', jid: MAYA }]), { text: '@Mayank and @15550100010, hi', mentions: [MAYA] })
    for (const items of ['x', { to: 'Lena Ortiz' }, null]) {
      const r = await s.b.http('POST', '/drafts', { items })
      assert.equal(r.status, 400, JSON.stringify(items))
    }
  } finally { await s.end() }
})

test('review: two checks at once (the session can call twice in a row): a yes while their files are still arriving approves neither', async () => {
  const s = await stage()
  let release: () => void = () => {}
  try {
    const dir = tmp()
    writeFileSync(join(dir, 'slow.pdf'), Buffer.alloc(4000, 1))
    writeFileSync(join(dir, 'quick.pdf'), Buffer.alloc(3000, 2))
    const send = s.b.sock.sendMessage.bind(s.b.sock)
    const gate = new Promise<void>(r => { release = r });
    (s.b.sock as any).sendMessage = async (jid: string, content: any, opts?: any) => { if (jid === SELF_JID && content.fileName === 'slow.pdf') await gate; return send(jid, content, opts) }
    const first = s.b.http('POST', '/drafts', { items: [{ to: 'Lena Ortiz', file: join(dir, 'slow.pdf') }] })
    await until(() => (s.b.bridge as any).showingFiles.size === 1)
    const second = s.b.http('POST', '/drafts', { items: [{ to: 'Maya mobile', file: join(dir, 'quick.pdf') }] })
    await until(() => (s.b.bridge as any).showingFiles.size === 2)
    assert.equal((s.b.bridge as any).showingFiles.size, 2, 'both are known to be arriving')
    await s.me.says('yes')
    // (his chat gets the line once the file in front of it has arrived: sends to WhatsApp go one at a time)
    release()
    assert.equal((await first).status, 200)
    assert.equal((await second).status, 200)
    await until(() => s.me.reads().some(t => /still arriving/.test(t)))
    assert.ok(s.me.reads().some(t => /still arriving/.test(t)))
    await tick(100)
    assert.equal((s.b.bridge as any).showingFiles.size, 0)
    assert.equal(s.to(LENA).length + s.to(MAYA).length, 0, 'his yes sent nothing')
    assert.equal(s.b.bridge.store.pendingDrafts().length, 2, 'both wait for a yes he gives after reading them')
  } finally { release(); await s.end() }
})

test('review: a .jpg that is not a photo goes as a file and he is told; key, password-store and database names, and other apps\' iCloud folders, never go', async () => {
  const s = await stage()
  try {
    const dir = tmp()
    writeFileSync(join(dir, 'scan.jpg'), Buffer.alloc(900, 1))
    const r = await s.assistant.putsUp([{ to: 'Lena Ortiz', file: join(dir, 'scan.jpg') }])
    assert.match(r.preview, /📎 scan\.jpg \(1 KB\) · as a file/)
  } finally { await s.end() }
  const ctx = { home: '/Users/someone', stateDirs: ['/Users/someone/.alfred/state'], allow: [], roots: [] }
  for (const f of ['putty.ppk', 'app-firebase-adminsdk-x1.json', 'bitwarden_export_2026.json', 'vault.1pux', 'chat.sqlite-wal', 'notes.db-journal']) assert.ok(refusedPath(`/Users/someone/work/${f}`, ctx), f)
  assert.match(refusedPath('/Users/someone/Library/Mobile Documents/iCloud~com~example~app/data.json', ctx)!, /Library/)
})
