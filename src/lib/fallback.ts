// A session Claude moved to another model mid-conversation (17 Dec 2026, ported from the owner's own assistant:
// claude-whatsapp e642656 and the watchdog part of fbdac30).
//
// What happened there: one question tripped a model's safeguards and Claude Code moved the WHOLE session to an older
// model (a "model_refusal_fallback" record, scope "session"), for good. On that model the session wrote its WhatsApp
// answers in the terminal instead of calling reply, five messages in a row. The watchdog compares the model on the
// session's command line with session.conf, and that still said the configured model, so nothing noticed. A fresh
// session starts on the configured model again.
//
// Any model: Alfred runs on whatever the person set (Sonnet, Opus, another), through ccd or not, so the sign is the
// record itself, never a model name. Any fallback record in the live session's chat file = a degraded session. The
// owner's assistant compares the model of the first answer with the latest one; on this Mac's 600 most recent chats that
// missed 2 of the 3 real fallbacks (they came before the first answer, so first and latest were the same model) and
// flagged 2 chats where the model had been changed by hand. So the chat file is read from where the last look stopped
// (the position kept per session in the watchdog's state): a record can't scroll out of view while the session works,
// and once seen it is remembered until a fresh session starts.
//
// The rule (src/lib/watchdog.ts decideWatch): restarted once idle (no turn, no helper or command), quietly, after the
// chat file has been still for a while (so the bridge's lost-reply guard can first send an answer the old session left
// in its terminal); messages still unanswered go to the fresh session as after any restart. What it costs the person:
// the fresh session has not got the conversation (it starts from its notes and the WhatsApp chat).

import { closeSync, openSync, readSync, statSync } from 'node:fs'

export type Fallback = { from: string | null; to: string | null; why: string; at: number | null }
/** How far into the live session's chat file the watchdog has looked, and the fallback it saw there (if any). */
export type FallbackScan = { sessionId: string; offset: number; found: Fallback | null }

/** the most read in one look (a long chat file is caught up over a few ticks) */
export const SCAN_MAX_BYTES = 8 * 1024 * 1024

const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
const isFallback = (d: any): boolean => {
  if (d?.type !== 'system') return false
  const sub = String(d.subtype ?? '')
  return sub === 'model_refusal_fallback' || (/fallback/i.test(sub) && (typeof d.fallbackModel === 'string' || typeof d.originalModel === 'string'))
}

/** The last fallback record in these chat-file lines written at or after `sinceMs` (a record with no time counts). */
export function fallbackIn(jsonl: string, sinceMs: number): Fallback | null {
  let out: Fallback | null = null
  for (const raw of jsonl.split('\n')) {
    if (!raw.includes('allback')) continue // cheap: almost every line is skipped unparsed
    let d: any
    try { d = JSON.parse(raw) } catch { continue }
    if (!isFallback(d)) continue
    const t = Date.parse(d.timestamp ?? '')
    const at = Number.isFinite(t) ? t : null
    if (at != null && at < sinceMs) continue
    const cat = str(d.apiRefusalCategory)
    out = { from: str(d.originalModel), to: str(d.fallbackModel), why: `its safeguards flagged a message${cat ? ` (${cat})` : ''}`, at }
  }
  return out
}

/**
 * One look at the live session's chat file: reads what it gained since `prev` stopped (whole lines only, at most
 * `maxBytes`), and keeps a fallback once seen. A new session id starts from the top. Never throws.
 */
export function scanFallback(path: string, sessionId: string, prev: FallbackScan | null | undefined, sinceMs: number, maxBytes = SCAN_MAX_BYTES): FallbackScan {
  const s: FallbackScan = prev && prev.sessionId === sessionId ? { ...prev } : { sessionId, offset: 0, found: null }
  if (s.found) return s // degraded until a fresh session
  let fd: number | null = null
  try {
    const size = statSync(path).size
    if (size < s.offset) s.offset = 0 // a different file under the same name: from the top
    const n = Math.min(maxBytes, size - s.offset)
    if (n <= 0) return s
    const buf = Buffer.alloc(n)
    fd = openSync(path, 'r')
    readSync(fd, buf, 0, n, s.offset)
    const end = buf.lastIndexOf(0x0a) // up to the last whole line: the line being written is read next time
    if (end < 0) {
      if (n === maxBytes) s.offset += n // one line longer than a whole look can't hold a record: step over it
      return s
    }
    s.found = fallbackIn(buf.subarray(0, end + 1).toString('utf8'), sinceMs)
    s.offset += end + 1
    return s
  } catch {
    return s // not there yet, unreadable: next tick
  } finally {
    if (fd != null) closeSync(fd)
  }
}
