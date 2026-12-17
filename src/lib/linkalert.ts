// "Tell me on my phone when the WhatsApp link drops" (ported from the owner's own assistant: his asks of 9 Nov 2026,
// after an 8-minute silent outage, "We need to build a robust feature", picked 13 Nov; claude-whatsapp 2864f18 +
// ad92cd5; brought to Alfred on his rule of 17 Dec 2026, "it should always have it").
//
// When the link is down Alfred cannot say so on WhatsApp, so the alert needs a second road to the phone. This file
// decides WHEN to use it (pure, tested); src/lib/phonealert.ts is the road. The watchdog (scripts/watchdog.ts) runs
// phoneAlertStep every tick (20 s). Nothing leaves the Mac until the person asked for it in WhatsApp and the part is on.
//
// Rules (his, unchanged):
//  - logged out of WhatsApp: alert at once, once (only the person can fix it: link it again).
//  - link lost, or the bridge not answering: alert after 7 minutes (short drops heal by themselves, and the bridge
//    itself waits 5 minutes after "another device took over").
//  - time the watchdog was not looking does not count: a Mac that slept all night, or had no internet itself, starts the
//    7 minutes afresh when it is back.
//  - one alert per outage, then "still down" 2 hours and 12 hours after it, then quiet.
//  - an outage is over only after 2 minutes of being connected (a link that flaps is one outage); then one "back" line,
//    and only if they were told it was down.
//  - never more than 4 pushes in an hour or 10 in a day, whatever happens.

import { sayWhen } from './reminders.ts'
import { PRODUCT } from './product.ts'
import type { PhoneAlertConfig, Sent } from './phonealert.ts'

export type DownKind = 'logged_out' | 'link' | 'bridge'
export type LinkAlertState = {
  /** when the watchdog first saw this outage */
  downSince: number | null
  kind: DownKind | null
  /** a "down" line for this outage reached the phone */
  told: boolean
  loggedOutSince: number | null
  /** the "logged out" line reached the phone (said once per outage, however the status flickers) */
  loggedOutTold: boolean
  /** the still-down reminders count from here */
  firstAlertAt: number | null
  stills: number
  /** connected again since (the outage is over once this has lasted) */
  upSince: number | null
  lastTickAt: number | null
  /** the last send that did not get through; the next try waits a little */
  lastTryAt: number | null
  /** no reminder before this (set when the watchdog has just come back from not running) */
  quietUntil: number | null
  /** when pushes went out, last 24 h */
  recent: number[]
  /** "alerts are off" has been written to the log for this outage */
  offNoted?: boolean
}
export const emptyLinkAlert = (): LinkAlertState => ({
  downSince: null, kind: null, told: false, loggedOutSince: null, loggedOutTold: false, firstAlertAt: null, stills: 0,
  upSince: null, lastTickAt: null, lastTryAt: null, quietUntil: null, recent: [],
})
export const LINK_GRACE_MS = 7 * 60_000
export const UP_SETTLE_MS = 2 * 60_000
/** the watchdog ticks every 20 s: a longer silence means the Mac slept or was off */
export const TICK_GAP_MS = 2 * 60_000
export const RETRY_MS = 2 * 60_000
/** "still down" this long after the first alert of the outage */
export const STILL_DOWN_AT_MS = [2 * 3600_000, 12 * 3600_000]
export const MAX_PER_HOUR = 4
export const MAX_PER_DAY = 10
/** on reconnect the bridge catches up on what they sent in the last six hours, not more (the bridge's stale window) */
const CATCH_UP_MS = 6 * 3600_000

export type Push = { what: 'down' | 'still' | 'back'; title: string; text: string }
export type LinkSignals = { now: number; responding: boolean; status: string | null; /** can the Mac itself reach the internet (null = not checked) */ online?: boolean | null }

const span = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 90 ? `${m} min` : `${Math.round(m / 6) / 10} hours` }

/** The words of a push: only the product's name, times and what to do. Nothing about the person, their chats or their number. */
function words(kind: DownKind, since: number, now: number, still: boolean): Push {
  const name = PRODUCT.title
  const at = `${sayWhen(since, now)}, ${span(now - since)}`
  const long = now - since > CATCH_UP_MS
  if (kind === 'logged_out') return {
    what: still ? 'still' : 'down', title: `${name}: logged out of WhatsApp`,
    text: `${name} ${still ? 'is still logged out of WhatsApp' : 'was logged out of WhatsApp'} (since ${at}). It can't fix this by itself: open the Claude app on your Mac and say: link ${name}'s WhatsApp again. Until then it sees none of your messages.`,
  }
  if (kind === 'bridge') return {
    what: still ? 'still' : 'down', title: `${name}: not running`,
    text: `${name} ${still ? 'has still not come back' : 'stopped answering'} on your Mac (since ${at}). Restarting by itself hasn't fixed it yet. Messages you send it are not being read.`,
  }
  return {
    what: still ? 'still' : 'down', title: `${name}: WhatsApp link down`,
    text: `${name} ${still ? 'is still cut off from WhatsApp' : 'lost its link to WhatsApp'} (since ${at}). It keeps trying to reconnect by itself. ${long
      ? 'When it is back it only catches up on the last six hours, so anything older will need sending again.'
      : 'What you send it now waits until it is back (it catches up on the last six hours).'}`,
  }
}

/**
 * One step, every watchdog tick.
 *   state   what to remember if nothing was pushed, or the push did not go out
 *   sent    what to remember once `push` reached the phone
 */
export function decideLinkAlert(prev: LinkAlertState, s: LinkSignals): { state: LinkAlertState; sent?: LinkAlertState; push: Push | null } {
  const now = s.now
  const recent = (prev.recent ?? []).filter(t => now - t < 24 * 3600_000)
  const gap = prev.lastTickAt != null && now - prev.lastTickAt > TICK_GAP_MS
  const base: LinkAlertState = { ...emptyLinkAlert(), ...prev, lastTickAt: now, recent }
  const cleared: LinkAlertState = { ...emptyLinkAlert(), lastTickAt: now, recent }
  const waitingToRetry = prev.lastTryAt != null && now - prev.lastTryAt < RETRY_MS
  const capped = recent.filter(t => now - t < 3600_000).length >= MAX_PER_HOUR || recent.length >= MAX_PER_DAY
  const went = (st: LinkAlertState): LinkAlertState => ({ ...st, lastTryAt: null, offNoted: false, recent: [...recent, now] })

  if (s.responding && s.status === 'connected') {
    if (prev.downSince == null) return { state: cleared, push: null }
    const upSince = prev.upSince ?? now
    const st = { ...base, upSince }
    if (now - upSince < UP_SETTLE_MS) return { state: st, push: null } // one good moment is not "back": a flapping link is one outage
    if (!prev.told) return { state: cleared, push: null } // never heard it was down: nothing to take back
    if (capped || now - upSince > 30 * 60_000) return { state: cleared, push: null } // a "back" that is half an hour late says nothing new
    if (waitingToRetry) return { state: st, push: null }
    const long = upSince - prev.downSince > CATCH_UP_MS
    const text = `${PRODUCT.title} is back (it was down from ${sayWhen(prev.downSince, now)} to ${sayWhen(upSince, now)}). ${prev.loggedOutTold
      ? 'It is linked again. Messages you sent while it was logged out may not have reached it: send again what still matters.'
      : long ? 'It only catches up on the last six hours: send again anything older that still matters.'
        : 'Anything you sent meanwhile is being picked up now.'}`
    return { state: st, sent: went(cleared), push: { what: 'back', title: `${PRODUCT.title}: back`, text } }
  }

  const kind: DownKind = !s.responding ? 'bridge' : s.status === 'logged_out' ? 'logged_out' : 'link'
  // The outage clock only runs while the watchdog is looking and the Mac itself is online.
  const restart = prev.downSince == null || (!prev.told && (gap || s.online === false))
  const st: LinkAlertState = {
    ...base, kind, upSince: null, downSince: restart ? now : prev.downSince,
    loggedOutSince: kind === 'logged_out' ? (prev.loggedOutSince ?? now) : prev.loggedOutSince,
    quietUntil: gap && prev.told ? now + LINK_GRACE_MS : prev.quietUntil,
  }
  if (s.online === false) return { state: st, push: null } // the Mac has no internet: nothing can go out, and it is not Alfred's link
  if (waitingToRetry) return { state: st, push: null }
  // The ceiling holds whatever happens, a logout too (review, 17 Dec 2026: the source let "logged out" past it, so a status
  // swinging between logged out and connected could buzz 240 times a day). A logout held back by it is not dropped: it
  // goes once the hour allows (not told yet, so asked again every tick).
  if (capped) return { state: st, push: null }
  // Logged out is news even after "link down", and it is said once however the status flickers afterwards.
  if (kind === 'logged_out' && !prev.loggedOutTold) {
    return { state: st, sent: went({ ...st, told: true, loggedOutTold: true, firstAlertAt: now, stills: 0 }), push: words('logged_out', st.loggedOutSince!, now, false) }
  }
  if (!prev.told) {
    if (now - st.downSince! < LINK_GRACE_MS) return { state: st, push: null }
    return { state: st, sent: went({ ...st, told: true, firstAlertAt: now, stills: 0 }), push: words(kind, st.downSince!, now, false) }
  }
  const due = STILL_DOWN_AT_MS[prev.stills]
  if (due != null && prev.firstAlertAt != null && now - prev.firstAlertAt >= due && now >= (st.quietUntil ?? 0)) {
    const about: DownKind = prev.loggedOutTold ? 'logged_out' : kind
    return { state: st, sent: went({ ...st, stills: prev.stills + 1 }), push: words(about, about === 'logged_out' ? (st.loggedOutSince ?? st.downSince!) : st.downSince!, now, true) }
  }
  return { state: st, push: null }
}

/**
 * The watchdog's whole step for the phone alert, as scripts/watchdog.ts runs it every tick (taken out of the script so the
 * stories can run it against a real bridge's /health). `cfg` is what the person set up in WhatsApp, or null while the
 * part is off: then nothing leaves the Mac, nothing is marked as told, and an outage is noted in the log once.
 * `online` is asked only while the link is down (it pings the internet).
 */
export async function phoneAlertStep(
  prev: Partial<LinkAlertState> | undefined,
  o: {
    now: number
    health: { status?: string | null } | null
    online: () => boolean | null
    cfg: PhoneAlertConfig | null
    send: (cfg: PhoneAlertConfig | null, push: Push) => Promise<Sent>
    record?: (event: string, data: Record<string, unknown>) => void
  },
): Promise<LinkAlertState> {
  const was: LinkAlertState = { ...emptyLinkAlert(), ...(prev ?? {}) }
  const downNow = !o.health || o.health.status !== 'connected'
  const la = decideLinkAlert(was, { now: o.now, responding: !!o.health, status: o.health?.status ?? null, online: downNow ? o.online() : null })
  if (!la.push) return la.state
  const result = await o.send(o.cfg, la.push)
  if (result !== 'off' || !was.offNoted) o.record?.('phone_alert', { what: la.push.what, kind: la.state.kind ?? was.kind, result })
  if (result === 'sent' || result === 'refused') return la.sent ?? la.state // "refused" will never go: stop trying
  if (result === 'failed') return { ...la.state, lastTryAt: o.now } // no network or a busy server: again in two minutes
  return { ...la.state, offNoted: true } // off: they are told nothing, so nothing is marked as told
}
