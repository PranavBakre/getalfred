// The backstop (ported from the owner's own assistant, claude-whatsapp 2ca1cdd + 15b6bcd + the backstop part of
// 46a0f77; his say as an Alfred launch, 17 Dec 2026: "does the app have feature parity to what we have? it should always
// have it"). On 1 Dec 2026 his assistant's live WhatsApp link said "connected" for hours while his messages sat at
// WhatsApp; WhatsApp for Mac, the official app, had every one of them. Every few minutes the bridge now compares the
// person's own "Message yourself" chat (where they talk to Alfred) in WhatsApp for Mac's copy with what the live link
// delivered. A message of theirs the live link never delivered is handed to the session late, they are told in one line,
// and the link is reconnected.
//
// This file decides WHICH of WhatsApp for Mac's messages were missed, and holds the timings. The bridge does the rest
// (src/bridge.ts, "backstop"). Without WhatsApp for Mac, or where its copy can't be read (no history helper, no Full
// Disk Access, old chats switched off), or where WhatsApp for Mac is signed in to another account, it does nothing.

import type { SelfChatMsg } from './history.ts'

/**
 * WhatsApp for Mac's message types the live path hands to the session: text, image, video, voice note, text with a link
 * (7: every one of 21 such rows in the owner's database had a link), document, gif.
 */
export const BACKSTOP_TYPES = new Set([0, 1, 2, 3, 7, 8, 11])

export type BackstopTimings = {
  /** compare this often (0 = off). Every 10 min, not 2: each check copies WhatsApp's whole database through the history helper */
  everyMs: number
  /** a message younger than this may still be on its way through the live link */
  graceMs: number
  /** after WhatsApp hands over a message of theirs that could not be opened, check this soon */
  soonMs: number
  /** no check this soon after the link (re)connects (the catch-up may still be arriving) */
  settleMs: number
  /** reconnect the link, and tell them, at most this often */
  gapMs: number
  /** after its own reconnect, how long to wait for the link to go down and come back */
  reconnectWaitMs: number
  /** ... and to stay up this long before telling them or handing anything over */
  reconnectSettleMs: number
}
export const BACKSTOP_TIMINGS: BackstopTimings = {
  everyMs: 10 * 60_000, graceMs: 2 * 60_000, soonMs: 150_000, settleMs: 60_000,
  gapMs: 30 * 60_000, reconnectWaitMs: 45_000, reconnectSettleMs: 8000,
}

export type MissCtx = {
  /** unix seconds */
  now: number
  /** did the live link deliver (or the bridge send, or already hand over) this WhatsApp id? */
  known: (id: string) => boolean
  /** the bridge's own messages start with these (the reply prefix, its marks) */
  ownPrefixes: string[]
  /** a message younger than this (s) may still be on its way through the live link */
  graceS: number
  /** messages before this (unix s) are not looked at (switch-on time, the bridge's 6-hour window) */
  notBefore: number
}

export function findMissed(rows: SelfChatMsg[], ctx: MissCtx): SelfChatMsg[] {
  const own = ctx.ownPrefixes.map(p => p.trim()).filter(Boolean)
  return rows.filter(r => {
    if (!r.id || r.at < ctx.notBefore || r.at > ctx.now - ctx.graceS) return false
    if (!BACKSTOP_TYPES.has(r.type)) return false
    const text = r.text.trim()
    if ((r.type === 0 || r.type === 7) && !text) return false
    // the bridge's own bubbles (also any whose id was never recorded) and replies from before 9 Nov 2026 (✳)
    if (own.some(p => text.startsWith(p)) || text.startsWith('✳ ')) return false
    return !ctx.known(r.id)
  })
}

/** "23:10", "23:10 and 23:11", "23:10, 23:11 and 23:20" in this Mac's time (like the line about the Mac's sleep) */
export function sentTimes(atUnix: number[]): string {
  const hm = (t: number) => { const d = new Date(t * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
  const ts = [...new Set(atUnix.map(hm))]
  return ts.length <= 1 ? (ts[0] ?? '') : `${ts.slice(0, -1).join(', ')} and ${ts[ts.length - 1]}`
}

/**
 * The one line the person gets (the bridge adds its 🛡 mark). `n` = how many still had to be handed over after the
 * reconnect (0 = the reconnect brought them all through the live link itself).
 */
export function lateLine(times: string, many: boolean, n: number, reconnected: boolean): string {
  const what = `your message${many ? 's' : ''} from ${times}`
  return n
    ? `WhatsApp didn't pass me ${what} in time. I found ${n === 1 ? 'it' : 'them'} in WhatsApp on this Mac${reconnected ? ' and reconnected' : ''}, and I'm on ${n === 1 ? 'it' : 'them'} now.`
    : `WhatsApp was holding back ${what}. I reconnected, and ${many ? 'they are' : 'it is'} through now.`
}

/**
 * What the session is told under a late message. `waiting`: a send check is waiting for his yes. `told`: the bridge's one
 * line about the delay went with this batch (it goes at most every 30 minutes, and can fail).
 */
export function lateNote(m: SelfChatMsg, nowS: number, waiting: boolean, told = true): string {
  const mins = Math.max(1, Math.round((nowS - m.at) / 60))
  return `his message sent at ${sentTimes([m.at])} ("${(m.text.trim() || m.label).slice(0, 120)}") never came through the live WhatsApp link; `
    + `the bridge found it ${mins} min late in WhatsApp on this Mac and handed it over now. `
    + (told ? 'The bridge has told him about the delay: answer the message itself, no long apology. ' : 'He has NOT been told about this delay: answer it, and say in a few words that it reached you late. ')
    + 'Coming this way it was not read as a yes, a stop, or any of the bridge\'s own words (settings, a switch, a rule, talk for me), and it is not his own fresh ask: a message to someone goes up for his yes even if he switched asking off, and tools that need his own message (laptop updates, the phone alert, a gap line) refuse it'
    + (waiting ? '. A send check is waiting, and if this reads as a yes, NOTHING was sent. Ask him to say yes again.' : '. If it asks for one of those, ask him to say it again.')
    + (m.file ? ` It has a ${m.label.replace(/[[\]]/g, '')}: get_media ${m.ref} gives the file${m.type === 3 ? ' and its transcript' : ''}.` : '')
}
