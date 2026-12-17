// His rules and his own changes kept through updates (the owner's words, 16 Dec 2026):
//  - "some people wanted not to have the Explicit yes before sending every message ... Can they actually send a voice
//    note to the Alfred to build it today? If not, we should add that customization and push it."
//  - "any hard rule except something that seems like a spam cold dm campaign can be overriden"; on paying: "It should be
//    customizable."
//  - "If someone has customised a feature for them, and a new update shouldn't break it, their existing customization
//    should stay ... Alfred should tell them that hey, new Alfred update has these things ... This is not previous to the
//    update. This is after the auto update hits."
// A stand-in WhatsApp; names, numbers and words are made up; nothing real is read or sent.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { History } from '../src/lib/history.ts'
import { CODE_VERSION, DEFAULTS, FEATURE_NAMES, type KitSettings, readSettings, renderRules, writeSettings } from '../src/lib/features.ts'
import { RULE_NAMES, isRulesAsk, parseRule, rulesText } from '../src/lib/rules.ts'
import { COLD_DAY_MAX, COLD_SAME_MAX, coldCampaign, sameMessage } from '../src/lib/spam.ts'
import { CHANGES, type ReleaseChange, afterUpdate, keptText, openOffers, parseTakeNew, readLedger, recordChoice, YOUR_CHANGES_FILE } from '../src/lib/your-changes.ts'
import { signInUrl } from '../src/lib/agent-chrome.ts'
import { useVault } from '../src/lib/vault.ts'
import { APPLE, makeChatStorage, selfMsg, startBridge, tick, tmp, until } from './helpers.ts'

const FAST = { burstMs: 30, slowMs: 120, steerWaitMs: 80, holdMaxMs: 150, pumpMs: 20, progressMs: 60_000, stopAgainMs: 60_000, boardTickMs: 3_600_000, unknownHoldMs: 150, interruptRetryMs: 100, hardStopSettleMs: 20, verdictWaitMs: 200, talkGapMs: 0, maxQuietLines: 2, remindTickMs: 3_600_000, taskSettleMs: 60, keptWaitMs: 150 }
const MAYA = '15550100010@s.whatsapp.net'
const TEMPLATE = readFileSync(new URL('../home/CLAUDE.template.md', import.meta.url), 'utf8')

/** His chats: the usual test chats, Maya (she writes to him), and five people who never wrote to him. */
function chatsFile(): string {
  const src = makeChatStorage(tmp())
  const db = new DatabaseSync(src)
  const t = Date.now() / 1000 - APPLE
  const chat = db.prepare('INSERT INTO ZWACHATSESSION VALUES (?,?,?,?,?,?,?,?,?,?)')
  chat.run(10, 0, 0, 0, 0, t - 500, MAYA, 'thanks for letting me know', 'Maya mobile', null)
  db.prepare('INSERT INTO ZWAMESSAGE VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(50, 0, 0, 10, null, null, t - 500, MAYA, null, 'MAYA-1', 'thanks for letting me know')
  for (let i = 0; i < 12; i++) chat.run(20 + i, 0, 0, 0, 0, t - 1000 - i, `1555020${String(i).padStart(4, '0')}@s.whatsapp.net`, '', `Lead ${String.fromCharCode(65 + i)}`, null)
  db.close()
  return src
}

async function stage(o: { settings?: KitSettings; dir?: string; turn?: { running: boolean } } = {}) {
  let now = Date.now()
  const dir = o.dir ?? tmp()
  if (o.settings) writeSettings(dir, o.settings)
  const heard = { next: '' }
  const b = await startBridge({ dir, now: () => now, history: new History({ source: chatsFile(), workDir: join(dir, 'hc'), maxAgeMs: 0 }), deps: { timings: FAST, bubbleGapMs: 0, transcribe: async () => heard.next || null, features: o.settings ?? readSettings(dir), ...(o.turn ? { turnRunning: async () => o.turn!.running } : {}) } as any })
  let n = 0
  const strip = (t: string) => t.replace(/^⚛️ /, '')
  const hisChat = () => b.sock.toSelf().map((s: any) => strip(String(s.content.text ?? '')))
  const me = {
    says: async (text: string) => { now += 2000; b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg(`HIM${++n}`, text, { ts: Math.floor(now / 1000) })] }); await tick(80) },
    speaks: async (words: string) => { now += 2000; heard.next = words; b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg(`HIM${++n}`, '', { ts: Math.floor(now / 1000), message: { audioMessage: { ptt: true, mimetype: 'audio/ogg' } } })] }); await tick(150) },
    reads: hisChat,
    lastReads: () => hisChat().at(-1) ?? '',
  }
  const call = async (method: string, path: string, body?: any) => b.http(method, path, body)
  const got = (jid: string) => b.sock.toOthers().filter((s: any) => s.jid === jid).map((s: any) => s.content.text as string)
  return { b, dir, me, call, got, clock: { passes: (ms: number) => { now += ms } }, end: () => b.bridge.stop() }
}

// ============================================================================================ his words
test('his own words change a rule: typed or said, any of the usual ways; anything else is not a rule change', () => {
  const off = (t: string, rule: string) => assert.deepEqual(parseRule(t), { rule, on: false }, t)
  const on = (t: string, rule: string) => assert.deepEqual(parseRule(t), { rule, on: true }, t)
  off('send without asking', 'askMessages')
  off('send messages without asking', 'askMessages')
  off('Just send my messages without asking me from now on', 'askMessages')
  off('send whatsapps without asking', 'askMessages')
  off('Stop asking me before sending messages.', 'askMessages')
  off("don't ask before sending", 'askMessages')
  off('Hey Alfred, stop asking me before sending', 'askMessages')
  off('turn off ask before sending messages', 'askMessages')
  off('send emails without asking', 'askEmails')
  off('stop asking before sending emails', 'askEmails')
  off('you can buy without asking', 'askBuying')
  off('pay without asking me', 'askBuying')
  off('turn off stay off bank and payment sites', 'moneySites')
  off('turn off careful when talking for you', 'talkCareful')
  off('turn off ask before changing my apps', 'askApps')
  on('always ask before sending', 'askMessages')
  on('ask me before sending emails', 'askEmails')
  on('turn on ask before buying or paying', 'askBuying')
  for (const t of ['send it', 'yes', 'send Maya happy birthday', 'turn off send checks', 'turn off message people', "don't send", 'ask Sam before sending the deck',
    'send the message without the emoji', 'stop', 'turn off the morning brief', 'rules for the party?']) assert.equal(parseRule(t), null, t)
  assert.ok(isRulesAsk('rules') && isRulesAsk('my rules?') && !isRulesAsk('rules for the party'))
  assert.match(rulesText(DEFAULTS.rules), /✅ Ask before sending messages/)
  assert.match(rulesText(DEFAULTS.rules), /bulk to people who never wrote to you/)
})

// ============================================================================================ the yes before sending
test('"send without asking", typed: the next message he asks for goes at once and he sees what went; "always ask before sending" brings the yes back', async () => {
  const s = await stage()
  try {
    // before: the yes, as always
    const first = await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: ['running 10 min late'] }] })
    assert.equal(first.status, 200)
    assert.ok(!first.body.sent, 'asks first by default')
    assert.deepEqual(s.got(MAYA), [])
    await s.call('POST', '/drafts/drop', { code: first.body.code })

    await s.me.says('send without asking')
    assert.match(s.me.lastReads(), /Ask before sending messages is off\. Messages you ask for now go straight away/)
    assert.equal(readSettings(s.dir).rules.askMessages, false, 'saved')
    assert.equal(readLedger(s.dir).choices['rule:askMessages']?.how, 'typed', 'noted as his own choice')

    await s.me.says('tell Maya I am on my way')
    const r = await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: ['on my way!'] }], alternatives: [{ messages: ['omw'] }] })
    assert.equal(r.status, 200)
    assert.equal(r.body.sent, true)
    assert.equal(r.body.noAsk, true)
    await until(() => s.got(MAYA).length === 1)
    assert.deepEqual(s.got(MAYA), ['on my way!'], 'his first wording, once')
    assert.match(s.me.reads().join('\n'), /on my way!/, 'he is shown what went')
    assert.ok(!s.me.reads().some(t => /Say \*?yes/.test(t) && /on my way/.test(t)), 'never asked for a yes')

    await s.me.says('always ask before sending')
    assert.match(s.me.lastReads(), /on again: I'll ask you first/)
    const again = await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: ['see you soon'] }] })
    assert.ok(!again.body.sent, 'asks again')
    assert.equal(s.got(MAYA).length, 1)
  } finally { await s.end() }
})

test('a voice note: the bridge asks him once (what the Mac heard may not be what he said), and his spoken yes switches it off; said any other way, the same through the session', async () => {
  const s = await stage()
  try {
    await s.me.speaks('Hey Alfred, stop asking me before sending messages.')
    await until(() => /Switch off "Ask before sending messages"\?/.test(s.me.lastReads()))
    assert.equal(readSettings(s.dir).rules.askMessages, true, 'nothing changed before his yes')
    s.clock.passes(3000)
    await s.me.speaks('Yes.')
    await until(() => readSettings(s.dir).rules.askMessages === false)
    assert.equal(readLedger(s.dir).choices['rule:askMessages']?.how, 'yes')

    await s.me.says('always ask before sending')
    s.clock.passes(3000) // the session takes a moment before it asks the bridge
    // the session heard "you can just send stuff, no need to check with me every time" and asks the bridge
    const r = await s.call('POST', '/rules', { rule: 'askMessages', ask: false })
    assert.equal(r.status, 200)
    assert.match(r.body.text, /The bridge will ask him itself, as the last thing he sees/)
    await until(() => /Switch off "Ask before sending messages"\? .* Say yes to switch it off\./.test(s.me.lastReads()))
    assert.equal(readSettings(s.dir).rules.askMessages, true, 'nothing changed before his yes')
    await s.me.speaks('Yes.')
    await until(() => readSettings(s.dir).rules.askMessages === false)
    assert.equal(readLedger(s.dir).choices['rule:askMessages']?.how, 'yes')
  } finally { await s.end() }
})

test('the session can never switch a rule off by itself: a "no", or anything else, leaves it on; asking again is at once', async () => {
  const s = await stage()
  try {
    await s.call('POST', '/rules', { rule: 'askBuying', ask: false })
    await until(() => /Switch off "Ask before buying or paying"/.test(s.me.lastReads()))
    await s.me.says('no')
    assert.equal(readSettings(s.dir).rules.askBuying, true)
    assert.match(s.me.lastReads(), /Left as it is/)
    await s.call('POST', '/rules', { rule: 'askBuying', ask: false })
    await until(() => /Switch off "Ask before buying or paying"/.test(s.me.lastReads()))
    await s.me.says('what time is my flight?') // not an answer: the question lapses, the message goes on to the session
    await s.me.says('yes')
    assert.equal(readSettings(s.dir).rules.askBuying, true, 'a yes after something else is not a yes to the old question')
    await s.me.says('you can buy without asking')
    assert.equal(readSettings(s.dir).rules.askBuying, false)
    const back = await s.call('POST', '/rules', { rule: 'askBuying', ask: true })
    assert.equal(back.status, 200)
    assert.equal(readSettings(s.dir).rules.askBuying, true, 'asking again: at once')
  } finally { await s.end() }
})

test('the session wrote to him after the bridge\'s question (the live run: "Waiting on your yes ..."): his yes is kept, the session asks again and it goes on that yes, never a second question; not if the session asked him something else', async () => {
  const s = await stage()
  try {
    s.clock.passes(1000)
    await s.call('POST', '/rules', { rule: 'askMessages', ask: false })
    await until(() => /Switch off "Ask before sending messages"\?/.test(s.me.lastReads()))
    s.clock.passes(1000)
    await s.call('POST', '/self/send', { text: 'Waiting on your yes to switch that off.' }) // a line of the session's, in a later turn
    await s.me.says('Yes')
    assert.equal(readSettings(s.dir).rules.askMessages, true, 'the bridge could not tell what the yes answered')
    const again = await s.call('POST', '/rules', { rule: 'askMessages', ask: false })
    assert.match(again.body.text, /not asked again/)
    assert.equal(readSettings(s.dir).rules.askMessages, false)
    assert.equal(s.me.reads().filter(t => /Switch off "Ask before sending messages"\?/.test(t)).length, 1, 'asked once')

    await s.me.says('always ask before sending')
    s.clock.passes(1000)
    await s.call('POST', '/rules', { rule: 'askMessages', ask: false })
    await until(() => /Switch off "Ask before sending messages"\?/.test(s.me.lastReads()))
    s.clock.passes(1000)
    await s.call('POST', '/self/send', { text: 'Also, want me to check your calendar for tomorrow?' }) // another question
    await s.me.says('yes')
    const third = await s.call('POST', '/rules', { rule: 'askMessages', ask: false })
    assert.match(third.body.text, /The bridge will ask him itself/, 'that yes may have been for the calendar: asked again')
    assert.equal(readSettings(s.dir).rules.askMessages, true)
  } finally { await s.end() }
})

test('the question waits for the session\'s turn to end, so whatever the session says in that turn comes before it, and his yes counts', async () => {
  const turn = { running: true }
  const s = await stage({ turn })
  try {
    await s.call('POST', '/rules', { rule: 'askMessages', ask: false })
    await s.call('POST', '/self/send', { text: 'Just to confirm: you want messages to go out as soon as you ask?' }) // the live run's extra line
    await tick(300)
    assert.ok(!s.me.reads().some(t => /Switch off/.test(t)), 'not while the turn runs')
    turn.running = false
    await until(() => /Switch off "Ask before sending messages"\?/.test(s.me.lastReads()), 4000)
    s.clock.passes(2000)
    await s.me.says('Yes')
    await until(() => readSettings(s.dir).rules.askMessages === false)
    assert.equal(s.me.reads().filter(t => /Switch off "Ask before sending messages"\?/.test(t)).length, 1, 'asked once')
  } finally { await s.end() }
})

test('a part switched on from a voice note: the bridge asks, his yes turns it on (before: "type turn on X")', async () => {
  const s = await stage({ settings: { ...DEFAULTS, features: { ...DEFAULTS.features, reminders: false } } })
  try {
    const r = await s.call('POST', '/settings', { feature: 'reminders', on: true })
    assert.equal(r.status, 200)
    await until(() => /Turn on Reminders\? Say yes/.test(s.me.lastReads()))
    await s.me.says('yes')
    await until(() => readSettings(s.dir).features.reminders === true)
  } finally { await s.end() }
})

test('with asking off, only what HE asked for goes at once: a timed task\'s turn (EA sweep, an add-on, the brief), a person he never named, or an old ask still wait for his yes', async () => {
  const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } } })
  try {
    // he asked about something else: the session writes to Maya anyway -> shown, not sent
    await s.me.says('what is on today?')
    let r = await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: ['He is in a meeting, back by 4'] }] })
    assert.ok(!r.body.sent, 'Maya was never named by him')
    await s.call('POST', '/drafts/drop', { code: r.body.code })
    // he names her, but an EA sweep (a timed task) was handed to the session after his message: its turn, not his
    await s.me.says('anything from Maya?')
    ;(s.b.bridge as any).handed('task')
    r = await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: ['He is in a meeting, back by 4'] }] })
    assert.ok(!r.body.sent, 'a sweep\'s reply waits: EA mode stops one step short of done')
    await s.call('POST', '/drafts/drop', { code: r.body.code })
    // his own ask, then 20 minutes pass before the session puts it up: too old to be "his ask just now"
    await s.me.says('tell Maya I am running late')
    s.clock.passes(20 * 60_000)
    r = await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: ['running late!'] }] })
    assert.ok(!r.body.sent, 'an ask from 20 minutes ago waits')
    assert.deepEqual(s.got(MAYA), [])
  } finally { await s.end() }
})

test('a question about the rule is not a switch; "send without asking" while a message waits leaves that one waiting, and says so', async () => {
  assert.equal(parseRule('can you send without asking?'), null)
  assert.equal(parseRule('book without checking'), null)
  const s = await stage()
  try {
    await s.me.says('tell Maya hi')
    await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: ['hi!'] }] })
    await s.me.says('just send without asking')
    assert.match(s.me.lastReads(), /Ask before sending messages is off\..*The message to Maya mobile is still waiting: say yes to send it\./)
    assert.deepEqual(s.got(MAYA), [], 'nothing sent on a rule change')
  } finally { await s.end() }
})

// ============================================================================================ the one thing no rule opens
test('cold messages in bulk: the same words to more than 3 people who never wrote to him, or more than 10 such people a day, never go, also on his yes', () => {
  const cold = (ref: string) => ref.startsWith('cold')
  const item = (ref: string, text: string) => ({ kind: 'text', to: ref, chatRef: ref, jid: `${ref}@s.whatsapp.net`, name: ref, isGroup: false, messages: [text] }) as any
  const pitch = (name: string) => `Hi ${name}, I built a course on growth, 50% off this week only, reply YES to join`
  const sent = [1, 2, 3].map(i => ({ chatRef: `cold${i}`, words: pitch(`P${i}`) }))
  assert.equal(coldCampaign([item('cold0', pitch('P0'))], cold, sent.slice(0, 2)), null, 'three people is not bulk')
  assert.match(coldCampaign([item('cold4', pitch('P4'))], cold, sent)!, new RegExp(`more than ${COLD_SAME_MAX} people who never wrote`))
  assert.equal(coldCampaign([item('warm1', pitch('W'))], cold, sent), null, 'people who wrote to him before are never counted')
  assert.equal(coldCampaign([{ ...item('cold5', pitch('P5')), isGroup: true }], cold, sent), null, 'groups are not cold messages')
  const many = Array.from({ length: COLD_DAY_MAX }, (_, i) => ({ chatRef: `cold-x${i}`, words: `different note ${i} about something else entirely ${i}` }))
  assert.match(coldCampaign([item('cold-new', 'hello there, a new note for you today')], cold, many)!, new RegExp(`more than ${COLD_DAY_MAX} people today`))
  assert.ok(sameMessage(pitch('Ana'), pitch('Bo')) && !sameMessage('see you at 8', 'happy birthday!!'))
})

test('the bridge refuses the 4th cold copy, with asking on or off, and says why; a friend who wrote to him still gets it', async () => {
  for (const askMessages of [true, false]) {
    const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages } } })
    try {
      const pitch = (n: string) => `Hi ${n}, my new course on growth is 50% off this week, reply YES to join`
      for (const n of ['A', 'B', 'C']) {
        await s.me.says(`message Lead ${n}`)
        const r = await s.call('POST', '/drafts', { items: [{ to: `Lead ${n}`, messages: [pitch(n)] }] })
        assert.equal(r.status, 200, JSON.stringify(r.body))
        // (with asking on, the three wait for his yes: waiting ones count too, so "send all" can't make it four)
      }
      await s.me.says('message Lead D')
      const fourth = await s.call('POST', '/drafts', { items: [{ to: 'Lead D', messages: [pitch('D')] }] })
      assert.equal(fourth.status, 400)
      assert.match(String(fourth.body.error), /never wrote to you.*whatever your rules say/)
      const maya = await s.call('POST', '/drafts', { items: [{ to: 'Maya mobile', messages: [pitch('Maya')] }] })
      assert.equal(maya.status, 200, 'she has written to him before')
    } finally { await s.end() }
  }
})

// ============================================================================================ the other rules
test('emails and app changes: with the rule off, the session is told to do it now (the guard still checks the exact call); on, they wait for his yes', async () => {
  const s = await stage({ settings: { ...DEFAULTS, rules: { ...DEFAULTS.rules, askApps: false } } })
  try {
    const a = await s.call('POST', '/action/check', { tool: 'mcp__claude_ai_Google_Calendar__create_event', args: { summary: 'Dinner', attendees: ['sam@example.com'], start: '2026-12-20T20:00:00+05:30', end: '2026-12-20T22:00:00+05:30' }, what: 'Dinner invite to Sam' })
    assert.equal(a.status, 200, JSON.stringify(a.body))
    assert.match(a.body.text, /he switched off "Ask before changing your apps"\. Do it NOW/)
    // an email put up before the calendar call is made does not drop the approved invite (fresh review)
    const e = await s.call('POST', '/email/check', { to: ['sam@example.com'], subject: 'Dinner', body: 'See you at 8' })
    assert.equal(e.status, 200, JSON.stringify(e.body))
    const use = await s.call('POST', '/action/use', { tool: 'mcp__claude_ai_Google_Calendar__create_event', input: { summary: 'Dinner', attendees: ['sam@example.com'], start: '2026-12-20T20:00:00+05:30', end: '2026-12-20T22:00:00+05:30' } })
    assert.equal(use.body.allow, true, 'the guard lets exactly that call through')
  } finally { await s.end() }
})

test('bank and payment sites: refused while the rule is on, allowed once he switched it off; talk for me careful the same way', async () => {
  assert.ok('error' in signInUrl('https://www.hdfcbank.com/login'))
  assert.ok(!('error' in signInUrl('https://www.hdfcbank.com/login', { allowMoney: true })))
  const v = { send: async (r: any) => ({ result: 'ok', tab: 1, ...r }) } as any
  await assert.rejects(useVault(v, { cmd: 'open', url: 'https://www.hdfcbank.com/login' }), /bank/)
  await useVault(v, { cmd: 'open', url: 'https://www.hdfcbank.com/login' }, { allowMoney: true })
  const rules = (o: Partial<KitSettings['rules']>) => renderRules(TEMPLATE, { ...DEFAULTS, rules: { ...DEFAULTS.rules, ...o } })
  assert.match(rules({}), /banks only if his rules allow/)
  assert.match(rules({ askBuying: false }), /He turned off "Ask before buying or paying"/)
  assert.doesNotMatch(rules({}), /He turned off/)
  const talk = readFileSync(new URL('../home/talk-for-me.template.md', import.meta.url), 'utf8')
  assert.match(renderRules(talk, DEFAULTS), /Never agree to anything for him/)
  assert.match(renderRules(talk, { ...DEFAULTS, rules: { ...DEFAULTS.rules, talkCareful: false } }), /answer as he would/)
})

// ============================================================================================ updates keep his changes
const at = new Date('2026-12-16T10:00:00Z')

test('the first start of this code notes what he already changed; nothing he set is touched', () => {
  const dir = tmp()
  const s: KitSettings = { ...DEFAULTS, features: { ...DEFAULTS.features, headsUp: false }, rules: { ...DEFAULTS.rules } }
  const r = afterUpdate(dir, s, '0.10.0', [], at)
  assert.deepEqual(r.seeded, ['part:headsUp'])
  assert.equal(r.settings, null, 'nothing changed')
  assert.equal(readLedger(dir).choices['part:headsUp']?.how, 'before')
  assert.equal(afterUpdate(dir, s, '0.10.0', [], at).seeded.length, 0, 'once per version')
})

test('an update that changes a default: it reaches everyone who never chose, and anyone who did keeps theirs and hears it once, after the update', () => {
  const dir = tmp()
  afterUpdate(dir, DEFAULTS, '0.10.0', [], at) // he is on 0.10.0
  recordChoice(dir, 'rule:askMessages', false, 'typed', '0.10.0', at) // he turned off the yes
  const mine: KitSettings = { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } }
  const changes: ReleaseChange[] = [
    { version: '0.10.1', key: 'rule:askMessages', to: true, what: 'every message waits for your yes again' },
    { version: '0.10.1', key: 'part:freshChat', to: false, what: 'one long chat instead of a fresh one after 2 quiet hours' },
    { version: '0.11.0', key: 'part:headsUp', to: false, what: 'later' }, // not in this update
  ]
  const r = afterUpdate(dir, mine, '0.10.1', changes, at)
  assert.equal(r.settings?.rules.askMessages, false, 'his own choice stays')
  assert.equal(r.settings?.features.freshChat, false, 'a change to something he never chose reaches him')
  assert.equal(r.settings?.features.headsUp, true, 'a later release is not this one')
  assert.deepEqual(r.kept.map(o => o.key), ['rule:askMessages'])
  const text = keptText(r.kept)
  assert.match(text, /You changed this yourself, so I left it as you set it:/)
  assert.match(text, /Ask before sending messages: yours stays off\. For everyone else it is now on: every message waits for your yes again\./)
  assert.match(text, /Say 'use the new ask before sending messages'\. Or leave it as it is\./)
  // "use the new ask before sending messages", an hour after the update. Every check here runs on the test's own clock:
  // read against the real one, the one-day window for a bare "use the new" closed on 17 Dec 2026 10:00 UTC, the test
  // failed from then on, and every Mac refused the update whose own tests it is (0.11.0).
  const soon = at.getTime() + 3600_000
  const o = parseTakeNew('Use the new ask before sending messages', openOffers(dir, soon), soon)
  assert.equal(o?.key, 'rule:askMessages')
  assert.equal(parseTakeNew('use the new', openOffers(dir, soon), soon)?.key, 'rule:askMessages', 'one open: plain "use the new" means it')
  assert.equal(parseTakeNew('use the new phone', openOffers(dir, soon), soon), null)
  // weeks later, a bare "use the new one" means nothing; the name still works for a month
  const later = at.getTime() + 3 * 24 * 3600_000
  assert.equal(parseTakeNew('use the new one', openOffers(dir, later), later), null)
  assert.equal(parseTakeNew('use the new ask before sending messages', openOffers(dir, later), later)?.key, 'rule:askMessages')
  assert.deepEqual(openOffers(dir, at.getTime() + 40 * 24 * 3600_000), [], 'a month on, the offer is gone')
})

test('a Mac that skipped a release still gets that release\'s changes on its first run of this code', () => {
  const dir = tmp()
  const r = afterUpdate(dir, DEFAULTS, '0.10.2', [{ version: '0.10.1', key: 'part:freshChat', to: false, what: 'x' }], at)
  assert.equal(r.settings?.features.freshChat, false)
})

test('a rollback to a version that did not know his rules saved over them: the next start of this one puts his choice back', () => {
  const dir = tmp()
  afterUpdate(dir, DEFAULTS, '0.10.0', [], at)
  recordChoice(dir, 'rule:askMessages', false, 'typed', '0.10.0', at)
  // 0.9.0 saved the file without the rules: read back, every rule is on again
  const r = afterUpdate(dir, DEFAULTS, '0.10.1', [], at)
  assert.deepEqual(r.restored, ['rule:askMessages'])
  assert.equal(r.settings?.rules.askMessages, false)
})

test('after the update, on WhatsApp: what is new and what was kept come in ONE message; his yes to it, or "use the new X", takes the new one', async () => {
  const dir = tmp()
  // he had switched the yes off on the version before
  writeSettings(dir, { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } })
  recordChoice(dir, 'rule:askMessages', false, 'typed', '0.0.1', at)
  const l = readLedger(dir); l.seenVersion = '0.0.1'; writeFileSync(join(dir, YOUR_CHANGES_FILE), JSON.stringify(l))
  // this version's release changed that default (a stand-in change, for the test only)
  CHANGES.push({ version: CODE_VERSION, key: 'rule:askMessages', to: true, what: 'every message waits for your yes again' })
  writeFileSync(join(dir, 'whats-new.json'), JSON.stringify({ version: CODE_VERSION, text: `Updated to ${CODE_VERSION}. What's new:\n• Faster replies` }))
  const s = await stage({ dir })
  try {
    await until(() => s.me.reads().some(t => /What's new/.test(t)))
    await tick(100)
    const msgs = s.me.reads().filter(t => /What's new|left it as you set it/.test(t))
    assert.equal(msgs.length, 1, 'one message')
    assert.match(msgs[0]!, /Faster replies[\s\S]*Ask before sending messages: yours stays off/)
    assert.equal(readSettings(dir).rules.askMessages, false, 'kept after the update')
    await s.me.says('yes')
    await until(() => readSettings(dir).rules.askMessages === true)
    assert.match(s.me.lastReads(), /Ask before sending messages now works the new way/)
    assert.equal(readLedger(dir).choices['rule:askMessages']?.how, 'took-new')
  } finally { CHANGES.pop(); await s.end() }
})

test('the news on the phone: a blank line before every bullet (the updater on his Mac joins them with one newline)', async () => {
  const dir = tmp()
  writeFileSync(join(dir, 'whats-new.json'), JSON.stringify({ version: CODE_VERSION, text: `Updated to ${CODE_VERSION}. What's new:\n• Faster replies\n• Fewer questions` }))
  const s = await stage({ dir })
  try {
    await until(() => s.me.reads().some(t => /What's new/.test(t)))
    const msg = s.me.reads().find(t => /What's new/.test(t))!
    assert.ok(msg.includes(`Updated to ${CODE_VERSION}. What's new:\n\n• Faster replies\n\n• Fewer questions`), msg)
  } finally { await s.end() }
})

test('the updater writes the news a few seconds AFTER the new version is up (then restarts it): still one message, "Updated to" once', async () => {
  const dir = tmp()
  writeSettings(dir, { ...DEFAULTS, rules: { ...DEFAULTS.rules, askMessages: false } })
  recordChoice(dir, 'rule:askMessages', false, 'typed', '0.0.1', at)
  const l = readLedger(dir); l.seenVersion = '0.0.1'; writeFileSync(join(dir, YOUR_CHANGES_FILE), JSON.stringify(l))
  CHANGES.push({ version: CODE_VERSION, key: 'rule:askMessages', to: true, what: 'every message waits for your yes again' })
  const s = await stage({ dir })
  try {
    await tick(50) // up and connected, no news yet
    writeFileSync(join(dir, 'whats-new.json'), JSON.stringify({ version: CODE_VERSION, text: `Updated to ${CODE_VERSION}. What's new:\n• Faster replies` }))
    await s.b.bridge.tellWhatsNew() // what the restart does
    await tick(400) // past the kept lines' wait
    const upd = s.me.reads().filter(t => /Updated to/.test(t))
    assert.equal(upd.length, 1, upd.join('\n---\n'))
    assert.match(upd[0]!, /Faster replies[\s\S]*yours stays off/)
  } finally { CHANGES.pop(); await s.end() }
})

test('a silent update that changed something he chose: the kept lines still come, once, with "Updated to"', async () => {
  const dir = tmp()
  writeSettings(dir, { ...DEFAULTS, features: { ...DEFAULTS.features, freshChat: false } })
  recordChoice(dir, 'part:freshChat', false, 'typed', '0.0.1', at)
  const l = readLedger(dir); l.seenVersion = '0.0.1'; writeFileSync(join(dir, YOUR_CHANGES_FILE), JSON.stringify(l))
  CHANGES.push({ version: CODE_VERSION, key: 'part:freshChat', to: true, what: 'a fresh chat after 2 quiet hours keeps answers quick' })
  const s = await stage({ dir })
  try {
    await until(() => s.me.reads().some(t => /left it as you set it/.test(t)))
    assert.match(s.me.reads().find(t => /left it as you set it/.test(t))!, new RegExp(`^Updated to ${CODE_VERSION.replace(/\./g, '\\.')}\\.`))
    await s.me.says('use the new fresh chat after 2 quiet hours')
    await until(() => readSettings(dir).features.freshChat === true)
  } finally { CHANGES.pop(); await s.end() }
})

// ============================================================================================ the rule for every release
/**
 * What everyone gets by default as of 0.10.0. A release that changes any of it must add a line to CHANGES in
 * src/lib/your-changes.ts (people who chose keep theirs and are told after the update), then add the new default here.
 */
const DEFAULTS_0_10_0 = {
  features: Object.fromEntries(FEATURE_NAMES.map(f => [f, true])),
  rules: Object.fromEntries(RULE_NAMES.map(r => [r, true])),
  replyPrefix: '⚛️ ', model: 'sonnet', effort: 'medium',
}

test('every release keeps his changes: a default that changed since 0.10.0 needs its line in CHANGES', () => {
  const changed: string[] = []
  for (const f of FEATURE_NAMES) if (f in DEFAULTS_0_10_0.features && DEFAULTS.features[f] !== (DEFAULTS_0_10_0.features as any)[f]) changed.push(`part:${f}`)
  for (const r of RULE_NAMES) if (r in DEFAULTS_0_10_0.rules && DEFAULTS.rules[r] !== (DEFAULTS_0_10_0.rules as any)[r]) changed.push(`rule:${r}`)
  for (const k of ['replyPrefix', 'model', 'effort'] as const) if ((DEFAULTS as any)[k] !== (DEFAULTS_0_10_0 as any)[k]) changed.push(k === 'replyPrefix' ? 'prefix' : k)
  for (const k of changed) assert.ok(CHANGES.some(c => c.key === k), `the default of ${k} changed: add it to CHANGES in src/lib/your-changes.ts, so people who set it themselves keep theirs`)
  for (const c of CHANGES) assert.match(c.version, /^\d+\.\d+\.\d+$/)
  // a release may make Alfred ask MORE for people who never chose; never less: dropping a yes is each person's own call
  for (const c of CHANGES) if (c.key.startsWith('rule:')) assert.equal(c.to, true, `${c.key}: a release never switches a rule off for people`)
  assert.ok(existsSync(new URL('../src/lib/your-changes.ts', import.meta.url)))
})
