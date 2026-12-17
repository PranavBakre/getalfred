// A session Claude moved to another model mid-conversation (17 Dec 2026, ported from the owner's assistant): one
// message tripped a model's safeguards and Claude Code answered with an older model for the rest of the session; on it
// the WhatsApp answers stayed in the terminal. The watchdog now starts a fresh session once it is idle. Any model: the
// sign is the fallback record, never a model name. Every story fails without src/lib/fallback.ts and its rule.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fallbackIn, scanFallback } from '../src/lib/fallback.ts'
import { FALLBACK_QUIET_MS, type WatchInput, decideWatch, emptyState } from '../src/lib/watchdog.ts'
import { selfMsg, startBridge, tmp, until } from './helpers.ts'

const ROOT = join(import.meta.dirname, '..')
const at = (ms: number) => new Date(ms).toISOString()
const answer = (model: string, t = Date.now()) => JSON.stringify({ type: 'assistant', timestamp: at(t), message: { model, content: [{ type: 'text', text: 'x' }] } })
const record = (o: Record<string, unknown> = {}, t = Date.now()) => JSON.stringify({ type: 'system', subtype: 'model_refusal_fallback', level: 'warning', trigger: 'refusal', scope: 'session', originalModel: 'claude-sonnet-5-5', fallbackModel: 'claude-sonnet-4-8', apiRefusalCategory: 'cyber', timestamp: at(t), ...o })
const userLine = JSON.stringify({ type: 'user', message: { content: 'hi' } })

test('fallbackIn: any fallback record = a degraded session, whatever the models (and before the first answer too); a model changed by hand is not one', () => {
  const start = Date.now() - 60_000
  const t0 = Date.now()
  assert.deepEqual(fallbackIn([userLine, answer('claude-sonnet-5-5'), record({}, t0), answer('claude-sonnet-4-8')].join('\n'), start),
    { from: 'claude-sonnet-5-5', to: 'claude-sonnet-4-8', why: 'its safeguards flagged a message (cyber)', at: t0 })
  // the owner's case on 17 Dec: Opus to an older Opus
  assert.equal(fallbackIn(record({ originalModel: 'claude-opus-5-5', fallbackModel: 'claude-opus-4-8' }), start)!.to, 'claude-opus-4-8')
  // the record came before the first answer: first and latest model are the same, still degraded
  assert.ok(fallbackIn([userLine, record(), answer('claude-sonnet-4-8'), answer('claude-sonnet-4-8')].join('\n'), start))
  // no model names in it at all, or a future subtype that still names a fallback model: degraded
  assert.deepEqual(fallbackIn(record({ originalModel: undefined, fallbackModel: undefined, apiRefusalCategory: undefined }, t0), start), { from: null, to: null, why: 'its safeguards flagged a message', at: t0 })
  assert.ok(fallbackIn(JSON.stringify({ type: 'system', subtype: 'model_fallback', fallbackModel: 'claude-haiku-5-0', timestamp: at(Date.now()) }), start))
  // not one: the model changed by hand (/model), an unrelated system line, a record from before this session started
  assert.equal(fallbackIn([answer('claude-opus-5-5'), answer('claude-fable-5-2')].join('\n'), start), null)
  assert.equal(fallbackIn(JSON.stringify({ type: 'system', subtype: 'compact_boundary', content: 'fallback mentioned in passing' }), start), null)
  assert.equal(fallbackIn(record({}, start - 3600_000), start), null)
  assert.equal(fallbackIn('{"cut li\n' + userLine, start), null)
})

test('scanFallback: reads on from where it stopped, so a record is never lost however much comes after it; kept until a fresh session', () => {
  const dir = tmp()
  const id = randomUUID()
  const file = join(dir, `${id}.jsonl`)
  const start = Date.now() - 60_000
  assert.deepEqual(scanFallback(file, id, null, start), { sessionId: id, offset: 0, found: null }, 'no chat file yet: nothing, no error')
  writeFileSync(file, [userLine, answer('claude-sonnet-5-5')].join('\n') + '\n')
  let s = scanFallback(file, id, null, start)
  assert.equal(s.found, null)
  const off = s.offset
  assert.ok(off > 0)
  // the record, then a line still being written: the record is seen, the half line is read next time
  appendFileSync(file, record() + '\n' + '{"type":"assistant","mess')
  s = scanFallback(file, id, s, start)
  assert.equal(s.found?.to, 'claude-sonnet-4-8')
  assert.ok(s.offset > off && s.offset < readFileSync(file).length, 'stops at the last whole line')
  // 2 MB more of work: the record is far out of any tail now, and stays known
  appendFileSync(file, 'sage":{}}\n' + (answer('claude-sonnet-4-8') + '\n').repeat(20_000))
  const kept = scanFallback(file, id, s, start)
  assert.equal(kept.found?.to, 'claude-sonnet-4-8')
  // a fresh session (a new chat id) starts clean
  const id2 = randomUUID()
  writeFileSync(join(dir, `${id2}.jsonl`), answer('claude-sonnet-5-5') + '\n')
  assert.equal(scanFallback(join(dir, `${id2}.jsonl`), id2, kept, start).found, null)
  // a long chat file is caught up over a few looks (at most maxBytes each)
  const id3 = randomUUID()
  const f3 = join(dir, `${id3}.jsonl`)
  writeFileSync(f3, (answer('claude-sonnet-5-5') + '\n').repeat(5000) + record() + '\n')
  let s3 = scanFallback(f3, id3, null, start, 100_000)
  let looks = 1
  while (!s3.found && looks < 100) { s3 = scanFallback(f3, id3, s3, start, 100_000); looks++ }
  assert.ok(s3.found && looks > 1, `found after ${looks} looks`)
})

const H = 3600_000
const NOW = Date.UTC(2026, 11, 17, 4, 30)
const input = (over: Partial<WatchInput> = {}): WatchInput => ({
  now: NOW,
  health: { status: 'connected', statusSinceMs: NOW - H, sendTimeoutsInARow: 0 },
  queue: { queued: 50, lastHisMessageAt: NOW - 600_000, lastReplyAt: NOW - 540_000, unanswered: [], oldestUndeliveredAt: null },
  channelCursor: 50,
  session: { running: true, startedAt: NOW - H, busy: null, claudeArgs: '/x/claude --model sonnet --effort medium' },
  heartbeat: { pid: 1, at: NOW - 5000 },
  channelInSession: true,
  unansweredSeen: null,
  intended: { model: 'sonnet', effort: 'medium' },
  rollover: { roll: false, reason: 'active' },
  transcriptWriteAt: NOW - 5 * 60_000,
  ...over,
})
const fb = { from: 'claude-sonnet-5-5', to: 'claude-sonnet-4-8', why: 'its safeguards flagged a message (cyber)' }

test('decideWatch: a fallback restarts an idle session, quietly; never a busy one; no fallback, no restart', () => {
  assert.equal(decideWatch(input(), emptyState()).action.do, 'none', 'no fallback: nothing (the command line still says sonnet)')
  const r = decideWatch(input({ fallback: fb }), emptyState())
  assert.equal(r.action.do, 'restart_session')
  assert.match((r.action as any).reason, /^Claude moved this session to claude-sonnet-4-8 from claude-sonnet-5-5 \(its safeguards flagged a message \(cyber\)\): starting a fresh session$/)
  assert.equal(r.state.owed?.tell, false, 'no "was stuck" message to him')
  const busy = decideWatch(input({ fallback: fb, session: { running: true, startedAt: NOW - H, busy: 'screen shows "esc to interrupt"', claudeArgs: null } }), emptyState())
  assert.deepEqual(busy.action, { do: 'none', note: 'Claude moved this session to claude-sonnet-4-8; will restart once idle' })
  const helper = decideWatch(input({ fallback: fb, session: { running: true, startedAt: NOW - H, busy: 'screen shows "agents"', claudeArgs: null } }), emptyState())
  assert.equal(helper.action.do, 'none', 'a helper still running: not cut off')
  // its chat file was written a moment ago (the bridge may still send an answer the old session left): wait
  assert.equal(decideWatch(input({ fallback: fb, transcriptWriteAt: NOW - 30_000 }), emptyState()).action.do, 'none')
  assert.equal(decideWatch(input({ fallback: fb, transcriptWriteAt: NOW - FALLBACK_QUIET_MS }), emptyState()).action.do, 'restart_session')
  // WhatsApp down, or back only a moment ago: wait (the bridge can't send the old session's answer meanwhile)
  assert.equal(decideWatch(input({ fallback: fb, health: { status: 'connected', statusSinceMs: NOW - 30_000, sendTimeoutsInARow: 0 } }), emptyState()).action.do, 'none')
  assert.equal(decideWatch(input({ fallback: fb, health: { status: 'reconnecting', statusSinceMs: NOW - 60_000, sendTimeoutsInARow: 0 } }), emptyState()).action.do, 'none')
  // a message of his about to be handed to it: wait for that turn
  assert.equal(decideWatch(input({ fallback: fb, queue: { ...input().queue!, oldestUndeliveredAt: NOW - 5000 } }), emptyState()).action.do, 'none')
  // with his messages waiting it still restarts (they go to the fresh session), and never in a loop
  const waiting = { queued: 52, lastHisMessageAt: NOW - 600_000, lastReplyAt: NOW - 900_000, unanswered: [{ seq: 52, at: NOW - 600_000, id: 'X', text: 'Done?' }], oldestUndeliveredAt: null }
  const w = decideWatch(input({ fallback: fb, queue: waiting, channelCursor: 52 }), emptyState())
  assert.equal(w.action.do, 'restart_session')
  assert.equal(w.state.owed?.upToSeq, 52, 'what it had is handed over')
  assert.equal(decideWatch(input({ now: NOW + 30_000, fallback: fb }), w.state).action.do, 'none', 'not again right away')
})

// ---- the real watchdog script: a stand-in bridge, a fake tmux, the session's chat file ----------------------------

const exec = promisify(execFile)

async function scriptRig() {
  const dir = tmp()
  const chats = tmp()
  writeFileSync(join(dir, 'token'), 'test-token\n')
  const b = await startBridge({ dir })
  ;(b.bridge as any).statusSince = Date.now() - 10 * 60_000 // WhatsApp has been up a while
  // the relaying channel: a child of this process, which plays the session's pane
  const channel = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  const startedS = Math.floor(Date.now() / 1000) - 600
  const id = randomUUID()
  writeFileSync(join(dir, 'session-chat.json'), JSON.stringify({ sessionId: id, at: startedS * 1000 + 2000 }))
  writeFileSync(join(dir, 'channel-cursor'), String(b.bridge.store.lastSeq()))
  const file = join(chats, `${id}.jsonl`)
  writeFileSync(file, [userLine, answer('claude-sonnet-5-5')].join('\n') + '\n')
  const tmux = join(tmp(), 'tmux')
  writeFileSync(tmux, `#!/bin/sh\ncase "$1" in\n  display) echo "${startedS} ${process.pid}";;\n  capture-pane) cat "$FAKE_PANE";;\nesac\n`)
  chmodSync(tmux, 0o755)
  const pane = join(tmp(), 'pane')
  const idle = () => writeFileSync(pane, 'Done.\n\n❯ \n  ? for shortcuts\n')
  const busy = () => writeFileSync(pane, 'Working…\n\n❯ \n  esc to interrupt\n')
  idle()
  const env = {
    CLAUDE_WA_STATE: dir, CLAUDE_WA_PORT: String(b.port), CLAUDE_WA_TMUX_NAME: 'cwa-fallback-test', TMUX_BIN: tmux, FAKE_PANE: pane,
    CLAUDE_WA_TRANSCRIPTS: chats, CLAUDE_WA_SESSION_CONF: join(ROOT, 'home/session.conf'), CLAUDE_WA_NO_CONFIG: '1',
  }
  const beat = () => writeFileSync(join(dir, 'channel-heartbeat'), JSON.stringify({ pid: channel.pid, at: Date.now() }))
  const still = () => { const t = new Date(Date.now() - 5 * 60_000); utimesSync(file, t, t) }
  const tickNow = async () => { beat(); return (await exec(process.execPath, [join(ROOT, 'scripts/watchdog.ts'), 'tick'], { env: { ...process.env, ...env } })).stdout.trim() }
  const stop = async () => { channel.kill(); await b.bridge.stop() }
  return { ...b, dir, file, idle, busy, still, tickNow, stop }
}

test('watchdog script: a fallback record in the live session\'s chat file restarts it once idle, never mid-turn; no record, no restart', async () => {
  const r = await scriptRig()
  try {
    r.still()
    assert.doesNotMatch(await r.tickNow(), /restart_session/, 'no fallback: no restart')
    appendFileSync(r.file, record() + '\n' + answer('claude-sonnet-4-8') + '\n')
    r.still()
    r.busy()
    assert.match(await r.tickNow(), /^note Claude moved this session to claude-sonnet-4-8; will restart once idle$/, 'mid-turn: never cut off')
    // the turn ends; lots of work was written since, the record is long out of any tail
    appendFileSync(r.file, (answer('claude-sonnet-4-8') + '\n').repeat(8000))
    r.still()
    r.idle()
    const out = await r.tickNow()
    assert.match(out, /^restart_session \d+ Claude moved this session to claude-sonnet-4-8 from claude-sonnet-5-5 \(its safeguards flagged a message \(cyber\)\): starting a fresh session$/)
    assert.match(readFileSync(join(r.dir, 'watchdog.log'), 'utf8'), /"event":"model_fallback","from":"claude-sonnet-5-5","to":"claude-sonnet-4-8"/)
  } finally { await r.stop() }
})

test('watchdog script: his message just answered (the chat file written a moment ago) holds the restart until the file is still', async () => {
  const r = await scriptRig()
  try {
    r.sock.emit('messages.upsert', { type: 'notify', messages: [selfMsg('F1', 'can we spoof it?')] })
    await until(() => (r.bridge.store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE kind='message'").get() as any).n === 1)
    writeFileSync(join(r.dir, 'channel-cursor'), String(r.bridge.store.lastSeq()))
    appendFileSync(r.file, record() + '\n' + answer('claude-sonnet-4-8') + '\n') // written just now
    assert.match(await r.tickNow(), /^note Claude moved this session/, 'not yet: the bridge may still send the old session\'s answer')
    r.still()
    assert.match(await r.tickNow(), /^restart_session /)
  } finally { await r.stop() }
})
