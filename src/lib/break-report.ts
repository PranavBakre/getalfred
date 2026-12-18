// When something breaks on this Mac, the Alfred team hears where (18 Dec 2026). The owner: "alfred is still not working
// on others btw. how do we actually debug this? how can other devices send us anon errors?" Until 0.11.3 only a failed
// update reached us (src/lib/problem-report.ts); a friend's Alfred could stop answering for hours (16 Dec) and
// all we had were screenshots. Now the watchdog (scripts/watchdog.ts, every 20 s) asks this module, each tick, whether
// something broke that it could not mend, and sends one problem report for it, in the same fixed shape as an update's:
// the versions, macOS, chip and node, a fixed word for where it broke, a fixed code, and for a crash the error's kind,
// code and place in Alfred's code, read by signature(). Never a message, a name, a number or an error's words.
//
//   crash       the bridge stopped with an error: a "fatal" line, or node's own report of an uncaught error (it ends
//               with "Node.js v24..."), in bridge.log since the last tick
//   whatsapp    LOGGED_OUT (the phone unlinked this Mac, or 14 days unused), or DOWN_<WhatsApp's code> after half an hour
//               of reconnecting while the Mac is online (DOWN when there was no code)
//   stuck       a part the watchdog restarted was still not working half an hour later ("NOT HEALTHY"), or it needed
//               more restarts than an hour allows ("HELD BACK"): <BRIDGE|SESSION>_<why>, or HELD_<BRIDGE|SESSION>_<why>;
//               only with the Mac awake the whole half hour (the watchdog's clock runs on through a sleep)
//   claude      Claude itself refuses, once she was told (ccd gets its minutes to move accounts first): LIMIT (the plan's
//               limit), LOGIN (a lapsed sign-in), ACCOUNT
//   unanswered  NOT_DELIVERED: a message of theirs never reached Claude in half an hour, with WhatsApp up and the Mac
//               awake all along. (Not one Claude had and didn't answer: a "thanks" often gets no answer, on purpose;
//               fresh review, 18 Dec 2026, found 14 of 650 in the owner's own assistant in a month.)
//
// Each goes once per release (and at most BREAKS_PER_DAY a day in all): sentKey and holdBack in
// src/lib/problem-report.ts. Off with the weekly count ("stop counting me"). Pure: the script reads the signals and
// sends.

import { signature } from './problem-report.ts'
import type { BlockedKind } from './claude-blocked.ts'

export const BROKEN_FOR_MS = 30 * 60_000
/** a gap this long between two ticks = the Mac slept (or the watchdog stopped): time starts again */
export const TICK_GAP_MS = 2 * 60_000
/** how much of what the bridge wrote since the last tick is read */
export const CRASH_READ = 64 * 1024

export type BreakStep = 'crash' | 'whatsapp' | 'stuck' | 'claude' | 'unanswered'
export type Break = { step: BreakStep; error: string; code: string; at: string }
export type BreakState = {
  /** how far into bridge.log the last tick read */
  logPos?: number
  /** the last tick, and since when ticks came without a gap (the Mac awake) */
  lastTickAt?: number
  awakeSince?: number
}
export type BreakSignals = {
  now: number
  /** bridge.log's size now, and a reader of a byte range of it */
  bridgeLog: { size: number; read: (from: number, to: number) => string } | null
  /** this version's folder: only places inside it are read from a crash */
  root: string
  health: { status: string; statusSinceMs?: number | null; lastDisconnectCode?: number | null } | null
  /** asked only when WhatsApp has been down long enough to matter */
  network: () => boolean | null
  /** the watchdog's note this tick, when it did nothing ("NOT HEALTHY ...", "HELD BACK: ...") */
  note: string | null
  /** Claude refusing right now, once she has been told (src/lib/claude-blocked.ts) */
  blocked: BlockedKind | null
  /** the oldest message of theirs with no answer yet, and whether the channel handed it to Claude */
  oldestUnanswered: { at: number; delivered: boolean } | null
}

/** A watchdog reason as a fixed word (the reasons carry numbers and times; none of that goes). */
export function whyCode(why: string): string {
  const rules: [RegExp, string][] = [
    [/^bridge not answering/, 'NOT_ANSWERING'],
    [/^WhatsApp link /, 'LINK_DOWN'],
    [/send has been hanging|sends in a row timed out/, 'SENDS_STUCK'],
    [/^usage limit/, 'USAGE_LIMIT'],
    [/^Claude refused before/, 'CLAUDE_REFUSED'],
    [/not handed to Claude/, 'NOT_HANDED'],
    [/never picked up/, 'NOT_PICKED_UP'],
    [/channel not running/, 'CHANNEL_DOWN'],
    [/^Claude moved this session/, 'MODEL_MOVED'],
    [/^session runs |switched-on parts changed/, 'WRONG_MODEL'],
  ]
  return rules.find(([re]) => re.test(why))?.[1] ?? 'OTHER'
}

/** The watchdog's note, when it says a part is broken past mending: the stuck code, or null. */
export function stuckCode(note: string | null): string | null {
  if (!note) return null
  let m = /^NOT HEALTHY .*? after restarting the (bridge|session) \((.*)\); stopped waiting/.exec(note)
  if (m) return `${m[1]!.toUpperCase()}_${whyCode(m[2]!)}`
  m = /^HELD BACK: (bridge|session) restart needed \((.*)\) but \d+ restarts in the last hour$/.exec(note)
  if (m) return `HELD_${m[1]!.toUpperCase()}_${whyCode(m[2]!)}`
  return null
}

/** What the bridge wrote since the last tick, when it holds a crash: node's own report of the error (the lines that are
 *  not the bridge's JSON) and the bridge's "fatal" line, up to the crash's end; or null. The bridge's other JSON lines are
 *  left out: their values can hold words said to the person (fresh review, 18 Dec 2026), and signature() reads only
 *  names out of what it gets, but nothing of theirs should reach it at all. */
export function crashText(text: string): string | null {
  const lines = text.split('\n')
  const isFatal = (l: string) => l.startsWith('{') && /"event":"fatal"/.test(l)
  let end = -1
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!
    if (/^Node\.js v\d+\.\d+\.\d+\s*$/.test(l) || isFatal(l)) end = i
  }
  if (end < 0) return null
  return lines.slice(Math.max(0, end - 80), end + 1).filter(l => !l.startsWith('{') || isFatal(l)).join('\n')
}

export function decideBreaks(prev: BreakState, sig: BreakSignals): { breaks: Break[]; state: BreakState } {
  const { now } = sig
  const breaks: Break[] = []
  const gap = prev.lastTickAt == null || now - prev.lastTickAt > TICK_GAP_MS
  const state: BreakState = { lastTickAt: now, awakeSince: gap ? now : (prev.awakeSince ?? now), logPos: prev.logPos }

  // the bridge crashed: read on from where the last tick stopped (the first tick only marks the end: old news)
  if (sig.bridgeLog) {
    const size = sig.bridgeLog.size
    if (prev.logPos == null) state.logPos = size
    else {
      const from = size < prev.logPos ? 0 : prev.logPos   // the log started again
      if (size > from) {
        const text = crashText(sig.bridgeLog.read(Math.max(from, size - CRASH_READ), size))
        if (text != null) breaks.push({ step: 'crash', ...signature(text, sig.root) })
      }
      state.logPos = size
    }
  }

  // WhatsApp
  const h = sig.health
  if (h?.status === 'logged_out') breaks.push({ step: 'whatsapp', error: '', code: 'LOGGED_OUT', at: '' })
  else if ((h?.status === 'reconnecting' || h?.status === 'connecting') && h.statusSinceMs != null
    && now - h.statusSinceMs > BROKEN_FOR_MS && now - state.awakeSince! > BROKEN_FOR_MS && sig.network() !== false) {
    const c = h.lastDisconnectCode
    breaks.push({ step: 'whatsapp', error: '', code: typeof c === 'number' && Number.isInteger(c) && c > 0 && c < 100000 ? `DOWN_${c}` : 'DOWN', at: '' })
  }

  // a part the watchdog could not bring back, the Mac awake the whole half hour
  const stuck = stuckCode(sig.note)
  if (stuck && now - state.awakeSince! > BROKEN_FOR_MS) breaks.push({ step: 'stuck', error: '', code: stuck, at: '' })

  // Claude refusing
  if (sig.blocked) breaks.push({ step: 'claude', error: '', code: sig.blocked.toUpperCase(), at: '' })

  // a message that never reached Claude: WhatsApp up, Claude not refusing, the Mac awake the whole half hour
  const u = sig.oldestUnanswered
  if (u && !u.delivered && h?.status === 'connected' && !sig.blocked && now - Math.max(u.at, state.awakeSince!) > BROKEN_FOR_MS) {
    breaks.push({ step: 'unanswered', error: '', code: 'NOT_DELIVERED', at: '' })
  }
  return { breaks, state }
}
