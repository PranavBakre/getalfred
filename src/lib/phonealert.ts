// The second road to the person's phone, for the one message WhatsApp cannot carry: "Alfred's WhatsApp link is down"
// (ported from the owner's own assistant, claude-whatsapp 2864f18 + ad92cd5; the rules of WHEN are src/lib/linkalert.ts).
//
// Off until they ask for it in WhatsApp ("tell me on my phone if WhatsApp drops"). The road is a push through ntfy
// (ntfy.sh): the Mac posts one line to a topic name only they know, and the free ntfy app on their phone, subscribed
// to that name, shows it. No account, no Mac permission, nothing about them in the request: the line says only that
// Alfred's link is down or back. Settings: <state>/phone-alert.json, written by the bridge when they ask,
//   { "enabled": true, "ntfy": { "server": "https://ntfy.sh", "topic": "three-random-words-1234" }, "setAt": "..." }
// and the part's switch (features.ts phoneAlert) on top: off = nothing goes, whatever the file says.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomInt } from 'node:crypto'
import { PRODUCT } from './product.ts'

export const PHONE_ALERT_FILE = 'phone-alert.json'
export const NTFY_SERVER = 'https://ntfy.sh'
export type PhoneAlertConfig = { enabled?: boolean; ntfy?: { server?: string; topic?: string }; setAt?: string; testedAt?: string }
export type Sent = 'sent' | 'off' | 'failed' | 'refused'

/** long enough not to be guessed, and not just digits */
export const validTopic = (t: string) => /^[A-Za-z0-9_-]{12,64}$/.test(t) && /[A-Za-z]/.test(t)

export function readPhoneAlertConfig(stateDir: string): PhoneAlertConfig | null {
  const p = join(stateDir, PHONE_ALERT_FILE)
  try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null } catch { return null }
}

export function writePhoneAlertConfig(stateDir: string, c: PhoneAlertConfig): void {
  const p = join(stateDir, PHONE_ALERT_FILE)
  writeFileSync(p + '.tmp', JSON.stringify(c, null, 1) + '\n', { mode: 0o600 })
  renameSync(p + '.tmp', p)
}

/** They asked for it, and it has a usable name (the part's switch is checked by the caller). */
export function phoneAlertReady(c: PhoneAlertConfig | null): boolean {
  return c?.enabled === true && typeof c.ntfy?.topic === 'string' && validTopic(c.ntfy.topic)
}

/**
 * 'off' = not set up or switched off (nothing left this Mac). 'failed' = it did not get through (no network, the server
 * is busy): try again later. 'refused' = the server said no for good (a bad topic, a blocked address): do not retry.
 * `fetchImpl` must be given: null (a test, a stand-in, a process that may not reach the internet) = 'off', nothing sent.
 */
export async function sendPhoneAlert(cfg: PhoneAlertConfig | null, push: { title: string; text: string; what?: string }, fetchImpl: typeof fetch | null): Promise<Sent> {
  const topic = cfg?.ntfy?.topic
  if (!fetchImpl || !phoneAlertReady(cfg) || typeof topic !== 'string') return 'off'
  const server = String(cfg!.ntfy?.server ?? NTFY_SERVER).replace(/\/+$/, '')
  if (!/^https:\/\//.test(server)) return 'off'
  try {
    const r = await fetchImpl(server, {
      method: 'POST', signal: AbortSignal.timeout(6000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic, title: push.title, message: push.text, priority: push.what === 'back' ? 3 : 4, tags: [push.what === 'back' ? 'white_check_mark' : 'warning'] }),
    })
    await r.body?.cancel().catch(() => {})
    return r.ok ? 'sent' : r.status === 429 || r.status >= 500 ? 'failed' : 'refused'
  } catch {
    return 'failed'
  }
}

const WORDS = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'garnet', 'harbor', 'indigo', 'juniper', 'kelp', 'lagoon', 'maple', 'nectar', 'onyx', 'pebble', 'quartz', 'raven', 'saffron', 'tundra', 'umber', 'velvet', 'willow', 'yarrow', 'zephyr', 'basalt', 'cobalt', 'dune', 'elm', 'flint', 'glacier', 'heron']
/** A name they can type on a phone and nobody can guess: four words and four digits (about 33 bits). */
export function newTopic(): string {
  const w = Array.from({ length: 4 }, () => WORDS[randomInt(WORDS.length)]!)
  return `${w.join('-')}-${String(randomInt(10_000)).padStart(4, '0')}`
}

/** The test push (what they see on the phone after "done"). */
export const TEST_PUSH = () => ({ what: 'back', title: `${PRODUCT.title}: test`, text: `This is where you'll hear it if ${PRODUCT.title} loses its WhatsApp link. Nothing is wrong right now.` })

/**
 * The steps, said for someone who has never heard of ntfy (the owner, 13 Nov 2026: "what is ntfy app? explain simple"):
 * what it is for, what they do, the name on a line of its own, and how a test comes.
 */
export const setupText = (topic: string) => [
  "If my link to WhatsApp drops, I can't tell you here. So I'll buzz your phone another way: through ntfy, a free app for alerts. No account, and nothing about you goes to it.",
  '',
  '1. Install ntfy from the App Store or Google Play.',
  '2. Open it, tap +, and type this name:',
  topic,
  "3. Tap Subscribe. Then say done here, and I'll send a test.",
  '',
  "Only someone with that name gets these alerts, and they only ever say my WhatsApp link is down or back. Say turn off phone alert to stop them.",
].join('\n')

export const testSentText = (topic: string) => `Sent a test to your phone just now. If it didn't show up, check the name in the ntfy app: ${topic}`
export const TEST_FAILED = "I couldn't reach the alert service just now. Say test phone alert to try again in a bit."
export const TEST_REFUSED = "The alert service turned that name down. Say tell me on my phone if WhatsApp drops, and I'll give you a new one."
export const NOT_SET_UP = "Your phone alert isn't set up yet. Say tell me on my phone if WhatsApp drops, and I'll walk you through it."
/** settings, for the part while it is on but not set up (src/lib/can-work.ts): ⬜ and this line */
export const SET_UP_LINE = "Phone alert if WhatsApp drops needs one step on your phone: say tell me on my phone if WhatsApp drops."

/** "test phone alert" (any time), "tell me on my phone if WhatsApp drops" (set it up), else null (the switch words are features.ts's). */
export function phoneAlertWords(text: string): 'setup' | 'test' | null {
  const t = text.toLowerCase().replace(/[’']/g, "'").replace(/[.!?]+$/g, '').replace(/^(?:hey |hi )?(?:alfred,? )?/, '')
    .replace(/^(?:please|pls|plz|can you|could you|will you|would you)\s+/, '').replace(/\s+please$/, '').replace(/\s+/g, ' ').trim()
  if (/^(?:send (?:me )?(?:a )?test(?: phone)? alert|test (?:my |the )?phone alerts?|phone alert test|send (?:me )?(?:a )?test to my phone)$/.test(t)) return 'test'
  if (/^(?:set up|setup|start|enable|give me) (?:a |my |the )?phone alerts?(?: if whatsapp drops)?$/.test(t) || /^phone alerts?(?: if whatsapp drops)?$/.test(t)) return 'setup'
  // "tell me on my phone if WhatsApp drops", "alert my phone when you lose whatsapp", "let me know on my phone if alfred goes down"
  const ask = /^(?:tell|alert|notify|ping|warn|buzz|text|message|let me know|inform|send (?:me )?(?:a |an )?(?:alert|push|notification))\b/.test(t)
  const phone = /\bmy phone\b/.test(t) || /\bme\b.*\bphone\b/.test(t) // their own phone: "tell Sam on his phone ..." is a message to Sam
  const who = /\b(?:whatsapp|alfred|you|your link|the link|link|connection)\b/.test(t)
  const drop = /\b(?:drops?|dropped|disconnects?|disconnected|goes down|go down|went down|is down|are down|goes offline|go offline|offline|stops? working|breaks?|dies|lose|loses|lost)\b/.test(t)
  return ask && phone && who && drop && t.length <= 120 ? 'setup' : null
}
