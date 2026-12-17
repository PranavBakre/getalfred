// The phone alert if WhatsApp drops (ported from the owner's own assistant, his asks of 9 and 13 Nov 2026; brought to Alfred
// on his rule of 17 Dec 2026, "it should always have it"): when it buzzes, how often, what it says, that nothing leaves the
// Mac until the person asked for it in WhatsApp, and that nothing about them is in a push.
// A stand-in WhatsApp and a fake ntfy: nothing is ever posted to the real ntfy.sh (a guard below fails the test if anything tries).

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { LINK_GRACE_MS, MAX_PER_DAY, MAX_PER_HOUR, emptyLinkAlert, phoneAlertStep, type LinkAlertState, type Push } from '../src/lib/linkalert.ts'
import { PHONE_ALERT_FILE, newTopic, phoneAlertWords, readPhoneAlertConfig, sendPhoneAlert, type PhoneAlertConfig, type Sent } from '../src/lib/phonealert.ts'
import { DEFAULTS, isOn, parseSwitch, readSettings } from '../src/lib/features.ts'
import { toolsFor } from '../src/channel.ts'
import { readLedger } from '../src/lib/your-changes.ts'
import { ME_LID, ME_PHONE, selfMsg, startBridge, tick, tmp } from './helpers.ts'

// Nothing in this file may reach the internet: any fetch that is not a fake handed in on purpose fails the test.
const realFetch = globalThis.fetch
let strayPosts = 0
before(() => { globalThis.fetch = (async (url: any, init?: any) => { if (!/^http:\/\/127\.0\.0\.1:/.test(String(url))) { strayPosts++; throw new Error(`a test tried to reach ${String(url)}`) } return realFetch(url, init) }) as typeof fetch })
after(() => { globalThis.fetch = realFetch; assert.equal(strayPosts, 0, 'nothing was posted outside this Mac') })

const T = new Date(2026, 10, 13, 18, 59).getTime()
const min = 60_000, tickMs = 20_000
const ON: PhoneAlertConfig = { enabled: true, ntfy: { server: 'https://ntfy.sh', topic: 'maple-onyx-quartz-heron-4821' } }
type Sim = { responding?: boolean; status: string | null; online?: boolean | null; result?: Sent }
/**
 * The watchdog's own step (phoneAlertStep, exactly as scripts/watchdog.ts runs it) over a timeline: `at(ms)` says what the
 * world looks like at that moment; ticks every 20 s unless `skip` says the Mac was asleep then.
 */
async function run(until: number, at: (ms: number) => Sim, skip: (ms: number) => boolean = () => false, start: LinkAlertState = emptyLinkAlert()) {
  let st: LinkAlertState = start
  const pushes: ({ atMin: number; result: string } & Push)[] = []
  for (let ms = 0; ms <= until; ms += tickMs) {
    if (skip(ms)) continue
    const w = at(ms)
    st = await phoneAlertStep(st, {
      now: T + ms, health: w.responding === false ? null : { status: w.status }, online: () => w.online ?? null, cfg: ON,
      send: async (_cfg, push) => { const result = w.result ?? 'sent'; if (result !== 'off') pushes.push({ atMin: Math.round(ms / min * 10) / 10, result, ...push }); return result },
    })
  }
  return { st, pushes, delivered: pushes.filter(p => p.result === 'sent') }
}
const down = (from: number, to: number, status = 'reconnecting') => (ms: number): Sim => ({ status: ms >= from && ms < to ? status : 'connected' })

// ------------------------------------------------------------------------------------------------- when it buzzes (his rules)
test('a short drop heals by itself and never buzzes the phone', async () => {
  assert.deepEqual((await run(30 * min, down(0, 6 * min))).pushes, [])
})

test('a link down for seven minutes: one alert, then quiet, then one "back" once it has held for two minutes', async () => {
  const { delivered } = await run(60 * min, down(0, 31 * min))
  assert.deepEqual(delivered.map(p => [p.atMin, p.what]), [[7, 'down'], [33, 'back']])
  assert.equal(delivered[0]!.title, 'Alfred: WhatsApp link down')
  assert.match(delivered[0]!.text, /^Alfred lost its link to WhatsApp \(since 6:59 pm, 7 min\)\. It keeps trying to reconnect by itself\. What you send it now waits until it is back/)
  assert.match(delivered[1]!.text, /^Alfred is back \(it was down from 6:59 pm to 7:30 pm\)\. Anything you sent meanwhile is being picked up now\./)
})

test('logged out: at once, said once, "still" at 2 h and 12 h, then silence, however the status flickers', async () => {
  // a missed health check every 30 minutes and a bridge restart now and then must not repeat "logged out"
  const { delivered } = await run(30 * 60 * min, ms => (ms % (30 * min) === 10 * min ? { responding: false, status: null } : ms % (4 * 60 * min) === 20 * min ? { status: 'connecting' } : { status: 'logged_out' }))
  assert.deepEqual(delivered.map(p => [p.atMin, p.what, p.title]), [
    [0, 'down', 'Alfred: logged out of WhatsApp'], [120, 'still', 'Alfred: logged out of WhatsApp'], [720, 'still', 'Alfred: logged out of WhatsApp'],
  ])
  assert.match(delivered[0]!.text, /logged out of WhatsApp.*can't fix this by itself: open the Claude app on your Mac and say: link Alfred's WhatsApp again/s)
  assert.match(delivered[2]!.text, /still logged out of WhatsApp \(since yesterday 6:59 pm, 12 hours\)/)
})

test('a drop that turns into a logout is news, and its reminders run from that news', async () => {
  const { delivered } = await run(14 * 60 * min, ms => ({ status: ms < 8 * min ? 'reconnecting' : 'logged_out' }))
  assert.deepEqual(delivered.map(p => [p.atMin, p.title]), [
    [7, 'Alfred: WhatsApp link down'], [8, 'Alfred: logged out of WhatsApp'], [128, 'Alfred: logged out of WhatsApp'], [728, 'Alfred: logged out of WhatsApp'],
  ])
  assert.match(delivered[1]!.text, /since 7:07 pm/) // when the logout happened, not when the link first dropped
})

test('a "logged out" that could not be sent is tried again, not forgotten', async () => {
  let first = true
  const { pushes } = await run(20 * min, ms => {
    if (ms < 8 * min) return { status: 'reconnecting' }
    const s: Sim = { status: 'logged_out', result: first ? 'failed' : 'sent' }
    first = false
    return s
  })
  assert.deepEqual(pushes.map(p => [p.atMin, p.title, p.result]), [
    [7, 'Alfred: WhatsApp link down', 'sent'], [8, 'Alfred: logged out of WhatsApp', 'failed'], [10, 'Alfred: logged out of WhatsApp', 'sent'],
  ])
})

test('a Mac that slept through the night does not wake up shouting', async () => {
  // the link dropped at 0; the Mac slept from minute 1 to minute 480; on waking the bridge reconnects within a minute
  const asleep = (ms: number) => ms > 1 * min && ms < 480 * min
  assert.deepEqual((await run(500 * min, down(0, 481 * min), asleep)).pushes, [])
  // still down after waking: the seven minutes start at the wake, and the text counts from there
  const stay = (await run(500 * min, down(0, 9999 * min), asleep)).delivered
  assert.deepEqual(stay.map(p => [p.atMin, p.what]), [[487, 'down']])
  assert.match(stay[0]!.text, /7 min\)/)
})

test('the Mac itself being offline is not an alert; the clock starts when its internet is back', async () => {
  const { delivered } = await run(60 * min, ms => ({ status: ms < 50 * min ? 'reconnecting' : 'connected', online: ms < 30 * min ? false : true }))
  assert.deepEqual(delivered.map(p => [p.atMin, p.what]), [[36.7, 'down'], [52, 'back']]) // seven minutes after its last offline moment
})

test('a link that flaps is one outage, and there is a ceiling on buzzes whatever happens', async () => {
  // connected for one tick every five and a half minutes
  const flap = (await run(3 * 60 * min, ms => ({ status: ms % 330_000 < tickMs ? 'connected' : 'reconnecting' }))).delivered
  assert.deepEqual(flap.map(p => p.what), ['down', 'still'])
  // worst case: 7+ minutes down, 2+ minutes up, over and over for a day
  const churn = (await run(24 * 60 * min, ms => ({ status: ms % (10 * min) < 7.5 * min ? 'reconnecting' : 'connected' }))).delivered
  for (let h = 0; h < 24; h++) assert.ok(churn.filter(p => p.atMin >= h * 60 && p.atMin < (h + 1) * 60).length <= MAX_PER_HOUR)
  assert.ok(churn.length <= MAX_PER_DAY, `${churn.length} pushes in a day of constant flapping`)
})

test('review: the ceiling holds for "logged out" too, whatever happens; a logout held back by it still goes once the hour allows', async () => {
  // a status swinging between logged out and connected every few minutes, all day (the source let each logout past the ceiling)
  const swing = (await run(36 * 60 * min, ms => ({ status: ms % (5 * min) < 2.5 * min ? 'logged_out' : 'connected' }))).delivered
  // rolling windows, as the rule counts them: any hour, any 24 hours
  for (const p of swing) {
    assert.ok(swing.filter(q => q.atMin > p.atMin - 60 && q.atMin <= p.atMin).length <= MAX_PER_HOUR, `the hour up to minute ${p.atMin}`)
    assert.ok(swing.filter(q => q.atMin > p.atMin - 24 * 60 && q.atMin <= p.atMin).length <= MAX_PER_DAY, `the day up to minute ${p.atMin}`)
  }
  assert.ok(swing.length >= 2, 'it still tells him')
  // four link-down alerts in the last hour, then a real logout: it waits for the hour, then goes, once
  const busy = await run(5 * 60 * min, ms => ({ status: ms < 4 * 10 * min ? (ms % (10 * min) < 7.5 * min ? 'reconnecting' : 'connected') : ms < 45 * min ? 'connected' : 'logged_out' }))
  const logouts = busy.delivered.filter(p => p.title === 'Alfred: logged out of WhatsApp' && p.what === 'down')
  assert.equal(logouts.length, 1, 'said once (its "still" reminder 2 hours later is the usual one)')
  assert.ok(logouts[0]!.atMin > 45 && logouts[0]!.atMin <= 75, `held back by the ceiling, then sent (minute ${logouts[0]!.atMin})`)
  assert.ok(busy.delivered.filter(p => p.atMin > logouts[0]!.atMin - 60 && p.atMin <= logouts[0]!.atMin).length <= MAX_PER_HOUR)
})

test('switched off: nothing is marked as told, so switching on mid-outage gets the real alert, not a stray "back"', async () => {
  const offThenOn = (await run(60 * min, ms => ({ status: ms < 40 * min ? 'reconnecting' : 'connected', result: ms < 30 * min ? 'off' : 'sent' }))).delivered
  assert.deepEqual(offThenOn.map(p => [p.atMin, p.what]), [[30, 'down'], [42, 'back']])
  const alwaysOff = await run(60 * min, ms => ({ status: ms < 40 * min ? 'reconnecting' : 'connected', result: 'off' }))
  assert.deepEqual(alwaysOff.pushes, [])
  assert.equal(alwaysOff.st.downSince, null)
})

test('a server that says no for good is not asked again; a busy one is asked again every two minutes, not every tick', async () => {
  assert.deepEqual((await run(60 * min, () => ({ status: 'reconnecting', result: 'refused' }))).pushes.map(p => p.atMin), [7])
  assert.deepEqual((await run(20 * min, () => ({ status: 'reconnecting', result: 'failed' }))).pushes.map(p => p.atMin), [7, 9, 11, 13, 15, 17, 19])
  // a "back" that cannot be delivered is dropped after half an hour: by then it says nothing new
  const lateBack = await run(120 * min, ms => ({ status: ms < 20 * min ? 'reconnecting' : 'connected', result: ms < 20 * min ? 'sent' : 'failed' }))
  assert.ok(lateBack.pushes.filter(p => p.what === 'back').length <= 16)
  assert.equal(lateBack.st.downSince, null)
})

test('the words stay true for a long outage: only the last six hours are caught up; a bridge that stopped says so', async () => {
  const { delivered } = await run(13 * 60 * min + 5 * min, down(0, 13 * 60 * min))
  assert.deepEqual(delivered.map(p => p.what), ['down', 'still', 'still', 'back'])
  assert.match(delivered[2]!.text, /still cut off from WhatsApp \(since yesterday 6:59 pm, 12\.1 hours\).*only catches up on the last six hours/s)
  assert.match(delivered[3]!.text, /down from yesterday 6:59 pm to 7:59 am\)\. It only catches up on the last six hours/)
  const dead = (await run(10 * min, () => ({ responding: false, status: null }))).delivered
  assert.equal(dead[0]!.title, 'Alfred: not running')
  assert.match(dead[0]!.text, /stopped answering on your Mac \(since 6:59 pm, 7 min\).*not being read/s)
  assert.equal(LINK_GRACE_MS, 7 * min)
})

// ------------------------------------------------------------------------------------------------- the road
test('nothing leaves the Mac until it is set up; then one request with only the alert words; no fetch handed in = nothing at all', async () => {
  const calls: { url: string; init: any; body: any }[] = []
  let status = 200
  const fake = (async (url: any, init: any) => { calls.push({ url: String(url), init, body: JSON.parse(init.body) }); return new Response('{}', { status }) }) as typeof fetch
  const push = { what: 'down', title: 'Alfred: WhatsApp link down', text: 'Alfred lost its link to WhatsApp.' }
  const topic = 'maple-onyx-quartz-heron-4821'
  for (const cfg of [null, {}, { enabled: false, ntfy: { topic } }, { enabled: 'false', ntfy: { topic } }, { enabled: 1, ntfy: { topic } }, { enabled: true, ntfy: { topic: 'short' } },
    { enabled: true, ntfy: { topic: '12345678901234' } }, { enabled: true, ntfy: { topic, server: 'http://plain.example' } }, { enabled: true }]) {
    assert.equal(await sendPhoneAlert(cfg as any, push, fake), 'off')
  }
  assert.equal(calls.length, 0)
  assert.equal(await sendPhoneAlert({ enabled: true, ntfy: { topic } }, push, null), 'off', 'a test or a stand-in passes no fetch: nothing goes')
  assert.equal(calls.length, 0)
  assert.equal(await sendPhoneAlert({ enabled: true, ntfy: { topic } }, push, fake), 'sent')
  assert.deepEqual(calls.map(c => ({ url: c.url, body: c.body, headers: c.init.headers })), [{ url: 'https://ntfy.sh', body: { topic, title: push.title, message: push.text, priority: 4, tags: ['warning'] }, headers: { 'content-type': 'application/json' } }])
  status = 403; assert.equal(await sendPhoneAlert({ enabled: true, ntfy: { topic } }, push, fake), 'refused')
  status = 429; assert.equal(await sendPhoneAlert({ enabled: true, ntfy: { topic } }, push, fake), 'failed')
  status = 503; assert.equal(await sendPhoneAlert({ enabled: true, ntfy: { topic } }, push, fake), 'failed')
  const offline = (async () => { throw new Error('offline') }) as unknown as typeof fetch
  assert.equal(await sendPhoneAlert({ enabled: true, ntfy: { topic } }, push, offline), 'failed')
  assert.match(newTopic(), /^[a-z]+-[a-z]+-[a-z]+-[a-z]+-\d{4}$/)
  assert.notEqual(newTopic(), newTopic())
})

test('his words: the ways people ask for it, the test, and what is not about it', () => {
  for (const t of ['tell me on my phone if WhatsApp drops', 'Tell me on my phone if whatsapp drops.', 'alert me on my phone when you lose WhatsApp', 'please let me know on my phone if Alfred goes down',
    'Hey Alfred, can you buzz my phone if the link drops?', 'notify me on my phone whenever whatsapp disconnects', 'phone alert', 'set up phone alerts', 'phone alert if WhatsApp drops']) {
    assert.equal(phoneAlertWords(t), 'setup', t)
  }
  for (const t of ['test phone alert', 'send me a test alert', 'test my phone alert', 'send a test to my phone']) assert.equal(phoneAlertWords(t), 'test', t)
  for (const t of ['tell Sam on his phone that whatsapp is down', 'notify me on my phone when the price drops', 'my phone dropped in the pool', 'is whatsapp down?',
    'tell me when the flight lands', 'turn off phone alert', 'what is a phone alert']) assert.equal(phoneAlertWords(t), null, t)
  assert.deepEqual(parseSwitch('turn off phone alert'), { feature: 'phoneAlert', on: false })
  assert.deepEqual(parseSwitch('turn on phone alerts'), { feature: 'phoneAlert', on: true })
  assert.deepEqual(parseSwitch('switch off the phone alert'), { feature: 'phoneAlert', on: false })
})

// ------------------------------------------------------------------------------------------------- stories through the bridge
async function stage() {
  const posts: { url: string; body: any; headers: any }[] = []
  let answer = 200
  const fakeNtfy = (async (url: any, init: any) => { posts.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers }); return new Response('{}', { status: answer }) }) as typeof fetch
  const b = await startBridge({ history: false, deps: { phoneAlertFetch: fakeNtfy } })
  let n = 0
  // his message comes in over a link that is up
  const says = async (text: string) => { b.bridge.status = 'connected'; b.sock.emit('messages.upsert', { type: 'notify', messages: [{ ...selfMsg(`HIM${++n}`, text), pushName: 'Maya Rivera' }] }); await tick(60) }
  const lastSaid = () => String(b.sock.toSelf().at(-1)?.content.text ?? '').replace(/^⚛️ /, '')
  // the watchdog: phoneAlertStep with this bridge's own /health, on a clock of the test's own
  let la: LinkAlertState | undefined
  const pushes: Push[] = []
  const watch = async (now: number, answering = true) => {
    const health = answering ? (await b.http('GET', '/health')).body : null
    la = await phoneAlertStep(la, {
      now, health, online: () => true, cfg: isOn(readSettings(b.dir), 'phoneAlert') ? readPhoneAlertConfig(b.dir) : null,
      send: async (cfg, push) => { const r = await sendPhoneAlert(cfg, push, fakeNtfy); if (r === 'sent') pushes.push(push); return r },
    })
  }
  const outage = async (status: string, minutes: number, from = T) => { b.bridge.status = status as any; for (let ms = 0; ms <= minutes * min; ms += tickMs) await watch(from + ms) }
  return { ...b, posts, says, lastSaid, watch, outage, pushes, answer: (s: number) => { answer = s } }
}

test('off by default: a new install has the part on but nothing set up, so an outage sends nothing anywhere; settings show the one step', async () => {
  const s = await stage()
  try {
    assert.equal(isOn(DEFAULTS, 'phoneAlert'), true, 'the part is on, like every part (his "all the features on")')
    assert.equal(readPhoneAlertConfig(s.dir), null)
    await s.outage('reconnecting', 30)
    await s.outage('logged_out', 5, T + 31 * min)
    assert.equal(s.posts.length, 0, 'not set up: no request left the Mac')
    await s.says('settings')
    assert.match(s.lastSaid(), /• ⬜ Phone alert if WhatsApp drops\n/)
    assert.match(s.lastSaid(), /Phone alert if WhatsApp drops needs one step on your phone: say tell me on my phone if WhatsApp drops\./)
  } finally { await s.bridge.stop() }
})

test('"tell me on my phone if WhatsApp drops": the steps and a name only he knows; his "done" sends one test push with nothing about him in it', async () => {
  const s = await stage()
  try {
    await s.says('tell me on my phone if WhatsApp drops')
    const steps = s.lastSaid()
    const topic = readPhoneAlertConfig(s.dir)?.ntfy?.topic ?? ''
    assert.match(topic, /^[a-z]+-[a-z]+-[a-z]+-[a-z]+-\d{4}$/)
    assert.ok(steps.includes(`type this name:\n${topic}\n`), 'the name on a line of its own')
    assert.match(steps, /through ntfy, a free app for alerts\. No account, and nothing about you goes to it\./)
    assert.match(steps, /Install ntfy from the App Store or Google Play/)
    assert.match(steps, /say done here, and I'll send a test/)
    assert.equal(statSync(join(s.dir, PHONE_ALERT_FILE)).mode & 0o777, 0o600, 'the name stays his: only he can read the file')
    assert.equal(readLedger(s.dir).choices['part:phoneAlert']?.how, 'typed', 'his own choice: an update never undoes it')
    assert.equal(s.posts.length, 0, 'nothing is sent before he has subscribed')
    const ev = (await s.http('GET', '/events?after=0&wait=0')).body.events
    assert.ok(!ev.some((e: any) => e.kind === 'message'), 'the bridge answered it itself: no session turn')

    await s.says('done')
    assert.equal(s.posts.length, 1, 'one test push')
    const p = s.posts[0]!
    assert.equal(p.url, 'https://ntfy.sh')
    assert.deepEqual(Object.keys(p.body).sort(), ['message', 'priority', 'tags', 'title', 'topic'])
    assert.equal(p.body.topic, topic)
    assert.deepEqual(p.headers, { 'content-type': 'application/json' })
    const all = JSON.stringify(p)
    for (const personal of [ME_PHONE, ME_LID, 'Maya', 'Rivera', 'tell me on my phone']) assert.ok(!all.includes(personal), `nothing about him in the push: ${personal}`)
    assert.equal(s.lastSaid(), `Sent a test to your phone just now. If it didn't show up, check the name in the ntfy app: ${topic}`)
    // "done" counts once, right after the steps; later it is just a word for the session
    await s.says('done')
    assert.equal(s.posts.length, 1)
    assert.ok((await s.http('GET', '/events?after=0&wait=0')).body.events.some((e: any) => e.kind === 'message' && e.payload.text === 'done'))
    await s.says('settings')
    assert.match(s.lastSaid(), /• ✅ Phone alert if WhatsApp drops\n/)
    assert.doesNotMatch(s.lastSaid(), /needs one step on your phone/)
    await s.says('test phone alert')
    assert.equal(s.posts.length, 2, '"test phone alert" any time')
  } finally { await s.bridge.stop() }
})

test('once set up, the watchdog keeps his timing rules against the real bridge: link down 7 min, back after 2 min held, logged out at once and once', async () => {
  const s = await stage()
  try {
    await s.says('tell me on my phone if WhatsApp drops')
    await s.says('done')
    const tests = s.posts.length
    await s.outage('reconnecting', 6) // heals before 7 minutes: nothing
    await s.outage('connected', 3, T + 7 * min)
    assert.equal(s.posts.length, tests, 'a short drop never buzzes')
    await s.outage('reconnecting', 10, T + 20 * min)
    assert.deepEqual(s.pushes.map(p => p.title), ['Alfred: WhatsApp link down'], 'after 7 minutes, once')
    await s.outage('connected', 1.5, T + 31 * min)
    assert.equal(s.pushes.length, 1, 'one good minute is not "back"')
    await s.outage('connected', 3, T + 33 * min)
    assert.deepEqual(s.pushes.map(p => p.title), ['Alfred: WhatsApp link down', 'Alfred: back'])
    await s.outage('logged_out', 10, T + 60 * min)
    assert.deepEqual(s.pushes.slice(2).map(p => p.title), ['Alfred: logged out of WhatsApp'], 'at once, and once')
    for (const push of s.posts.slice(tests)) assert.ok(!JSON.stringify(push).includes(ME_PHONE) && !JSON.stringify(push).includes('Maya'), 'nothing about him')
    // the bridge itself not answering: after 7 minutes too
    await s.outage('connected', 3, T + 80 * min)
    for (let ms = 0; ms <= 8 * min; ms += tickMs) await s.watch(T + 120 * min + ms, false)
    assert.equal(s.pushes.at(-1)!.title, 'Alfred: not running')
  } finally { await s.bridge.stop() }
})

test('"turn off phone alert": nothing goes during an outage; "turn on phone alert" brings the steps back with the same name', async () => {
  const s = await stage()
  try {
    await s.says('tell me on my phone if WhatsApp drops')
    const topic = readPhoneAlertConfig(s.dir)?.ntfy?.topic
    await s.says('turn off phone alert')
    assert.equal(s.lastSaid(), 'Phone alert if WhatsApp drops is off.')
    assert.equal(readSettings(s.dir).features.phoneAlert, false)
    await s.outage('reconnecting', 20)
    assert.equal(s.posts.length, 0, 'switched off: nothing leaves the Mac')
    await s.says('test phone alert')
    assert.match(s.lastSaid(), /is off\. Say turn on phone alert to use it again\./)
    assert.equal(s.posts.length, 0)
    await s.says('turn on phone alert')
    assert.equal(readSettings(s.dir).features.phoneAlert, true)
    assert.ok(s.lastSaid().includes(`type this name:\n${topic}\n`), 'the same name: he is already subscribed to it')
  } finally { await s.bridge.stop() }
})

test('a test the service cannot take: no internet says try again; a name turned down for good is dropped, and the next setup gives a new one', async () => {
  const s = await stage()
  try {
    await s.says('tell me on my phone if WhatsApp drops')
    const first = readPhoneAlertConfig(s.dir)?.ntfy?.topic
    s.answer(503)
    await s.says('done')
    assert.equal(s.lastSaid(), "I couldn't reach the alert service just now. Say test phone alert to try again in a bit.")
    s.answer(403)
    await s.says('test phone alert')
    assert.match(s.lastSaid(), /turned that name down/)
    assert.equal(readPhoneAlertConfig(s.dir)?.enabled, false)
    s.answer(200)
    await s.says('tell me on my phone if WhatsApp drops')
    const second = readPhoneAlertConfig(s.dir)?.ntfy?.topic
    assert.ok(second && second !== first, 'a new name')
  } finally { await s.bridge.stop() }
})

test('the session: phone_alert only while the part is on; setting it up needs his own message; test and status; the bridge says the words', async () => {
  assert.ok(toolsFor(DEFAULTS).some(t => t.name === 'phone_alert'))
  assert.ok(!toolsFor({ ...DEFAULTS, features: { ...DEFAULTS.features, phoneAlert: false } }).some(t => t.name === 'phone_alert'))
  const s = await stage()
  try {
    assert.equal((await s.http('POST', '/phone-alert', { action: 'setup' })).status, 403, 'not without his message')
    assert.equal(readPhoneAlertConfig(s.dir), null)
    assert.match((await s.http('POST', '/phone-alert', { action: 'status' })).body.text, /^Not set up/)
    // a voice note the bridge could not read as these words: the session asks with his message's id
    s.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('VOICE1', 'can you buzz me somewhere if you ever lose whatsapp?')] })
    await tick(60)
    const r = await s.http('POST', '/phone-alert', { action: 'setup', message_id: 'VOICE1' })
    assert.equal(r.status, 200)
    assert.equal(readLedger(s.dir).choices['part:phoneAlert'], undefined, 'the session\'s call records no choice of his')
    assert.match(r.body.text, /sent him the steps and the name to subscribe to itself/)
    assert.match(s.lastSaid(), /type this name:/)
    assert.match((await s.http('POST', '/phone-alert', { action: 'status' })).body.text, /^Set up on \d{4}-\d\d-\d\d: .*name "[a-z-]+\d{4}"/)
    const t = await s.http('POST', '/phone-alert', { action: 'test' })
    assert.match(t.body.text, /^Done; the bridge told him: "Sent a test to your phone just now/)
    assert.equal(s.posts.length, 1)
    await s.says('turn off phone alert')
    assert.equal((await s.http('POST', '/phone-alert', { action: 'test' })).status, 403, 'off: the session can not use it')
  } finally { await s.bridge.stop() }
})

test('a test run and a stand-in never reach ntfy: a bridge given no road says it could not reach the service, and posts nothing', async () => {
  const b = await startBridge({ history: false })
  try {
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('H1', 'tell me on my phone if WhatsApp drops')] })
    await tick(60)
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('H2', 'done')] })
    await tick(60)
    assert.match(String(b.sock.toSelf().at(-1)?.content.text), /couldn't reach the alert service/)
    assert.ok(existsSync(join(b.dir, PHONE_ALERT_FILE)))
    assert.equal(strayPosts, 0)
  } finally { await b.bridge.stop() }
})

test('review: with a send check waiting, his "yes" or "ok" after the steps is never taken as "done"', async () => {
  const posts: any[] = []
  const fakeNtfy = (async (_url: any, init: any) => { posts.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }) }) as typeof fetch
  const b = await startBridge({ deps: { phoneAlertFetch: fakeNtfy } })
  try {
    const d = await b.http('POST', '/drafts', { items: [{ to: 'Lena Ortiz', messages: ['running 10 min late'] }] })
    assert.equal(d.status, 200)
    b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('H1', 'tell me on my phone if WhatsApp drops')] })
    await tick(80)
    assert.match(String(b.sock.toSelf().at(-1)?.content.text), /type this name:/)
    for (const [id, word] of [['H2', 'ok'], ['H3', 'yes']]) {
      b.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg(id!, word!)] })
      await tick(80)
    }
    assert.equal(posts.length, 0, 'no test push: those words are about the waiting check')
  } finally { await b.bridge.stop() }
})
