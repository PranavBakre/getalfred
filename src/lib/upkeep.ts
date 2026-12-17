// Alfred's own upkeep, handled by the bridge without any model (17 Dec 2026). The owner: "alfred updating itself should
// definitely be", and on 0.10.0 reaching most Macs only at 11:17: updates checked every hour, never cutting off work.
//
//  - "update yourself" / "update Alfred" / "check for updates" (his whole message, typed or a voice note): the bridge
//    asks the installed command whether a newer release is out (`cli update --check`), says one line, and starts the
//    update job (launchd's <prefix>.update, so the update is never a child of the bridge it restarts). The job tests the
//    new version first and switches only once Alfred is free (GET /busy, below).
//  - What an update restarts (bin/cli activate): the bridge (WhatsApp link, the quick talker, the job board, sends in
//    flight), the keeper (session-keeper.sh) and Alfred's own browser (pages the session is using). The Claude session
//    itself (tmux) keeps running and is replaced by the watchdog once idle (the code version is part of its stamp). So
//    the switch waits while the session is mid-turn or runs a command or a background agent, a job is on the board, a
//    message to someone is going out, or his message is still waiting for its answer.
//  - After the switch the new bridge tells him: the release's WHATSNEW lines (tellWhatsNew), or "Updated to X." for a
//    silent release. A failure is one plain line. The ask waits in <state>/update-ask.json across the restarts.
//  - The hourly timer: an update is run by the version before it, which writes its own timer; the new bridge rewrites
//    and reloads it (`cli update-timer`, which refuses while an update runs: reloading the job would end it).

import { execFile } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { paneBusy, parsePs, processBusy } from './idle.ts'
import { LiveCount } from './live-count.ts'
import { PRODUCT } from './product.ts'

export const ASK_FILE = 'update-ask.json'
/** An ask nothing answered by then is let go (an update waiting all day for a free moment). */
export const ASK_MAX_MS = 26 * 3600_000
/** The update job never started (or left no result) this long after the ask: he hears it did not start. */
export const START_WAIT_MS = 15 * 60_000
/** His newest message waits for its answer: the session may be about to start on it. */
export const FRESH_MS = 10 * 60_000
/** He and Alfred talked this recently: a back-and-forth may be going on (the switch restarts the bridge twice). */
export const TALK_QUIET_MS = 3 * 60_000
/**
 * A tested release has waited this long for a free moment: only a turn or a send holds it back now, so a job nobody
 * closed, a shell that never ends or a word in Claude Code's footer can never stop updates for good (the fix could not
 * reach a Mac that never updates).
 */
export const LOOSE_AFTER_MS = 24 * 3600_000
/** And after this long it switches at the first moment with no message either way for 10 minutes. */
export const FORCE_AFTER_MS = 48 * 3600_000

/** "update yourself", "update Alfred", "check for updates" (his whole message; never a bare "update?", which asks how a job is going). */
export function isUpdateAsk(text: string): boolean {
  const t = text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/[.!?]+$/, '').replace(/^(please|pls|plz|can you|could you|hey alfred|alfred),? /, '').replace(/,? (please|pls|plz)$/, '').trim()
  return /^(update|upgrade) (your ?self|alfred)( now| to the (latest|newest)( version)?)?$/.test(t)
    || /^(check|look) for (an |any )?(updates?|upgrades?|a new version)$/.test(t)
    || /^(update|upgrade) to the (latest|newest)( version)?$/.test(t)
    || /^(get|install) the (latest|newest) version( of alfred)?$/.test(t)
}

export type UpdateCheck = { kind: 'newer' | 'newest' | 'skipped' | 'offline'; version?: string }
/** `cli update --check` prints one line: "newer 0.11.0" | "newest 0.10.0" | "skipped 0.11.0" | "offline". */
export function parseCheck(out: string): UpdateCheck {
  const m = out.trim().split('\n').at(-1)?.trim().match(/^(newer|newest|skipped)\s+(\d{1,3}\.\d{1,3}\.\d{1,4}(?:-[0-9a-z.]{1,20})?)$/)
  return m ? { kind: m[1] as UpdateCheck['kind'], version: m[2] } : { kind: 'offline' }
}

export const UPDATING = (v: string) => `Updating to ${v}. I keep working while it gets ready, and tell you when it's in.`
export const UPDATE_LATER = (v: string) => `Version ${v} is out. I'll update when I'm done with what I'm working on.`
export const ALREADY_UPDATING = (v: string) => `Already updating to ${v}. I'll tell you when it's done.`
export const NEWEST = (v: string) => `I'm already on the newest version (${v}).`
export const SKIPPED = (v: string, cur: string) => `Version ${v} didn't pass its checks on this Mac, so I'm staying on ${cur}.`
export const CANT_CHECK = "I couldn't check for updates just now. Nothing changed, and I check again by myself every hour."
export const NOT_STARTED = "I couldn't start the update just now. Nothing changed, and I check again by myself every hour."
export const UPDATED = (v: string) => `Updated to ${v}.`
export const FAILED_CHECKS = (v: string, cur: string) => `The update to ${v} didn't pass its checks on this Mac, so nothing changed. I'm still on ${cur}.`
export const ROLLED_BACK = (v: string, cur: string) => `The update to ${v} didn't run here, so I went back to ${cur} by myself.`
export const NOT_FETCHED = (v: string, cur: string) => `I couldn't download ${v} just now, so I'm still on ${cur}. I'll try again by myself within the hour.`
export const STILL_WAITING = (v: string) => `The update to ${v} is still waiting for a quiet moment. It goes in by itself, at the latest by tomorrow.`

/** a > b for x.y.z versions (a pre-release tag is ignored) */
export function newer(a: string, b: string): boolean {
  const p = (s: string) => s.split('-')[0]!.split('.').map(n => Number(n) || 0)
  const [x, y] = [p(a), p(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

/** His ask, kept across the bridge restarts an update makes. */
export type UpdateAsk = { at: number; from: string; to: string }
export function readAsk(stateDir: string): UpdateAsk | null {
  try {
    const j = JSON.parse(readFileSync(join(stateDir, ASK_FILE), 'utf8'))
    return typeof j.at === 'number' && typeof j.from === 'string' && typeof j.to === 'string' ? { at: j.at, from: j.from, to: j.to } : null
  } catch { return null }
}
export function writeAsk(stateDir: string, a: UpdateAsk): void { writeFileSync(join(stateDir, ASK_FILE), JSON.stringify(a) + '\n', { mode: 0o600 }) }
export function clearAsk(stateDir: string): void { rmSync(join(stateDir, ASK_FILE), { force: true }) }

/** What the update job left (install-state.json): its last result and when, and whether an update runs now. */
export type JobState = { result?: string; resultAt?: number; running: boolean }

/**
 * Where his ask stands. version = this bridge's own version; news = the version whose WHATSNEW lines the bridge sends
 * (whats-new.json), so a release with news is not followed by a second "Updated to X.".
 */
export function decideAsk(o: { ask: UpdateAsk; now: number; version: string; job: JobState; news: string | null }): { do: 'wait' } | { do: 'done'; say: string | null } {
  const { ask, now, version, job } = o
  if (now - ask.at > ASK_MAX_MS) return { do: 'done', say: newer(version, ask.from) ? null : STILL_WAITING(ask.to) }
  if (newer(version, ask.from)) {
    if (job.running) return { do: 'wait' } // the update is still finishing (its news is written last)
    return { do: 'done', say: o.news === version ? null : UPDATED(version) }
  }
  if (job.running) return { do: 'wait' }
  if (job.resultAt == null || job.resultAt < ask.at) return now - ask.at > START_WAIT_MS ? { do: 'done', say: NOT_STARTED } : { do: 'wait' }
  const r = job.result ?? ''
  if (/failed its checks/.test(r)) return { do: 'done', say: FAILED_CHECKS(ask.to, version) }
  if (/rolled back|failed after switching/.test(r)) return { do: 'done', say: ROLLED_BACK(ask.to, version) }
  if (/could not get|could not download/.test(r)) return { do: 'done', say: NOT_FETCHED(ask.to, version) }
  if (/could not check/.test(r)) return { do: 'done', say: CANT_CHECK }
  if (/ready/.test(r)) return { do: 'wait' } // tested and waiting for a free moment: the next hourly check switches
  if (/up to date/.test(r)) return { do: 'done', say: NEWEST(version) }
  return { do: 'done', say: null }
}

/**
 * The session is working (for an update's switch): its footer says a turn, a command or a background agent runs, or a
 * command or Claude's keep-awake runs under it. Only clear signs count: a screen that can't be read, or a question on it,
 * must never hold updates back for good.
 */
export function sessionWorking(pane: string | null, procs: { pid: number; ppid: number; command: string }[] | null, rootPid: number | null): string | null {
  if (pane != null) {
    const p = paneBusy(pane)
    if (p && p !== 'input prompt not visible') return `the session: ${p}`
  }
  if (procs && rootPid) {
    const b = processBusy(procs, rootPid)
    if (b) return `the session: ${b}`
  }
  return null
}

/** How the bridge reaches the installed command and launchd (src/bridge.ts main wires the real one; tests a fake). */
export type UpkeepCtl = {
  check: () => Promise<UpdateCheck>
  /** start the update job; false = it could not be started */
  start: () => Promise<boolean>
  job: () => JobState
  /** rewrite and reload the hourly timer: 'current' | 'reloaded' | 'busy' (an update runs) | 'failed' */
  timer: () => Promise<string>
}

export type UpkeepTimings = { tickMs: number; timerFirstMs: number; timerAgainMs: number; timerTries: number }
export const UPKEEP_TIMINGS: UpkeepTimings = { tickMs: 60_000, timerFirstMs: 120_000, timerAgainMs: 10 * 60_000, timerTries: 12 }

/** What the bridge lends the upkeep (its WhatsApp, its clock, its busy check). */
export type UpkeepHost = {
  stateDir: string
  version: string
  now: () => number
  ctl: UpkeepCtl | null
  /** how long WhatsApp has been connected now (0 = not connected) */
  connectedForMs: () => number
  say: (text: string) => Promise<boolean>
  busy: () => Promise<string | null>
  log: (event: string, data?: Record<string, unknown>) => void
  count: { url?: string | null; fetch?: typeof fetch; env?: NodeJS.ProcessEnv; newId?: () => string; rand?: () => number }
  timings?: Partial<UpkeepTimings>
}

export class Upkeep {
  readonly count: LiveCount
  private h: UpkeepHost
  private t: UpkeepTimings
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private timerTimer: ReturnType<typeof setTimeout> | null = null
  private ticking = false
  private stopped = false
  /** an "update yourself" being looked into: a second one meanwhile shares it (never two update jobs) */
  private planning: Promise<{ say: string; start: string | null }> | null = null

  constructor(h: UpkeepHost) {
    this.h = h
    this.t = { ...UPKEEP_TIMINGS, ...(h.timings ?? {}) }
    this.count = new LiveCount({ stateDir: h.stateDir, url: h.count.url, version: h.version, fetch: h.count.fetch, now: h.now, env: h.count.env, newId: h.count.newId, rand: h.count.rand, log: h.log })
  }

  /** The minute tick (his ask's outcome, the weekly count) and the timer upkeep a little after start. */
  start(): void {
    if (this.t.tickMs > 0) {
      this.tickTimer = setInterval(() => void this.tick(), this.t.tickMs)
      this.tickTimer.unref()
    }
    if (this.h.ctl && this.t.timerFirstMs >= 0) this.scheduleTimer(this.t.timerFirstMs, 1)
  }

  stop(): void {
    this.stopped = true
    if (this.tickTimer) clearInterval(this.tickTimer)
    if (this.timerTimer) clearTimeout(this.timerTimer)
  }

  private scheduleTimer(ms: number, n: number): void {
    this.timerTimer = setTimeout(() => void this.ensureTimer(n), ms)
    this.timerTimer.unref()
  }

  /** The hourly timer, rewritten and reloaded by this (new) version; never while an update runs (tried again later). */
  async ensureTimer(n = 1): Promise<string> {
    if (!this.h.ctl || this.stopped) return 'none'
    let r = 'failed'
    try { r = await this.h.ctl.timer() } catch { /* tried again */ }
    this.h.log('update_timer', { result: r, try: n })
    if ((r === 'busy' || r === 'failed') && n < this.t.timerTries && !this.stopped) this.scheduleTimer(this.t.timerAgainMs, n + 1)
    return r
  }

  /** One minute's upkeep. Never throws, never blocks anything else (both parts keep their own one-at-a-time guard). */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return
    this.ticking = true
    try {
      await this.askTick().catch(e => this.h.log('update_ask_failed', { error: String((e as Error)?.message ?? e).slice(0, 160) }))
      // the weekly count: off the start-up and reply paths, failures stay in the log
      void this.count.tick(this.h.connectedForMs(), () => this.h.connectedForMs() > 0).catch(() => {})
    } finally { this.ticking = false }
  }

  /** His "update yourself" waits for its outcome: say it once, then let it go. */
  async askTick(): Promise<void> {
    const ask = readAsk(this.h.stateDir)
    if (!ask || !this.h.ctl || this.h.connectedForMs() <= 0) return
    let news: string | null = null
    try { const w = JSON.parse(readFileSync(join(this.h.stateDir, 'whats-new.json'), 'utf8')); if (w?.text) news = String(w.version) } catch { /* none */ }
    const d = decideAsk({ ask, now: this.h.now(), version: this.h.version, job: this.h.ctl.job(), news })
    if (d.do === 'wait') return
    if (d.say && !(await this.h.say(d.say))) return // not sent: tried again next minute
    clearAsk(this.h.stateDir)
    this.h.log('update_ask_done', { from: ask.from, to: ask.to, now: this.h.version, said: !!d.say })
  }

  /**
   * "update yourself", first half: what he hears now, and the version to start the update job for (null = nothing to
   * start). The bridge says the line first, then calls startUpdate. A second ask while this one is looked into gets
   * "already updating" (or the same answer), never a second job.
   */
  async planUpdate(): Promise<{ say: string; start: string | null }> {
    if (this.planning) {
      const first = await this.planning
      return first.start ? { say: ALREADY_UPDATING(first.start), start: null } : first
    }
    this.planning = this.plan()
    try { return await this.planning } finally { this.planning = null }
  }

  private async plan(): Promise<{ say: string; start: string | null }> {
    const ctl = this.h.ctl!
    const cur = this.h.version
    const job = ctl.job()
    const c = await ctl.check().catch((): UpdateCheck => ({ kind: 'offline' }))
    this.h.log('update_asked', { check: c.kind, latest: c.version ?? null, running: job.running })
    if (c.kind === 'offline') return { say: CANT_CHECK, start: null }
    if (c.kind === 'newest' || !c.version || !newer(c.version, cur)) return { say: NEWEST(cur), start: null }
    if (c.kind === 'skipped') return { say: SKIPPED(c.version, cur), start: null }
    const waiting = readAsk(this.h.stateDir)
    if (job.running || (waiting && waiting.to === c.version && this.h.now() - waiting.at < ASK_MAX_MS)) {
      if (!waiting) writeAsk(this.h.stateDir, { at: this.h.now(), from: cur, to: c.version })
      return { say: ALREADY_UPDATING(c.version), start: null }
    }
    const busy = await this.h.busy().catch(() => null)
    writeAsk(this.h.stateDir, { at: this.h.now(), from: cur, to: c.version })
    return { say: busy ? UPDATE_LATER(c.version) : UPDATING(c.version), start: c.version }
  }

  /**
   * "update yourself", second half, after his line went: the update job (it tests the new version first and switches
   * only once Alfred is free: bin/cli update, wait_free). False = it did not start (he is told; nothing is left waiting).
   */
  async startUpdate(): Promise<boolean> {
    if (await this.h.ctl!.start().catch(() => false)) return true
    clearAsk(this.h.stateDir)
    return false
  }
}

// ---------------------------------------------------------------------------------------------------- the real Mac

const sh = (cmd: string, args: string[], o: { env?: NodeJS.ProcessEnv; timeout: number }): Promise<{ code: number; out: string }> =>
  new Promise(r => execFile(cmd, args, { env: o.env, timeout: o.timeout, maxBuffer: 1 << 20 }, (e: any, out) => r({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out ?? '') })))

/**
 * The installed command (<app>/current/bin/cli) and launchd, for this Mac. The command finds the install the same way the
 * update job does: only what differs from the defaults is passed (so the timer it writes is byte for byte the one an
 * update writes).
 */
export function realUpkeep(c: { APP_DIR: string; LABEL_PREFIX?: string; CLAUDE_WA_PORT?: string; CLAUDE_WA_TMUX_NAME?: string }, o: { launchctl?: string; home?: string } = {}): UpkeepCtl {
  const up = PRODUCT.name.toUpperCase().replace(/-/g, '_')
  const app = c.APP_DIR
  const label = `${c.LABEL_PREFIX || `local.${PRODUCT.name}`}.update`
  const env: NodeJS.ProcessEnv = { HOME: o.home ?? homedir(), USER: userInfo().username, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' }
  if (app !== join(o.home ?? homedir(), `.${PRODUCT.name}`)) env[`${up}_HOME`] = app
  if (c.LABEL_PREFIX && c.LABEL_PREFIX !== `local.${PRODUCT.name}`) env[`${up}_LABEL_PREFIX`] = c.LABEL_PREFIX
  if (c.CLAUDE_WA_PORT && Number(c.CLAUDE_WA_PORT) !== PRODUCT.port) env[`${up}_PORT`] = c.CLAUDE_WA_PORT
  if (c.CLAUDE_WA_TMUX_NAME && c.CLAUDE_WA_TMUX_NAME !== PRODUCT.name) env[`${up}_TMUX`] = c.CLAUDE_WA_TMUX_NAME
  const cli = join(app, 'current', 'bin', 'cli')
  const domain = `gui/${userInfo().uid}`
  const kick = async () => (await sh(o.launchctl ?? '/bin/launchctl', ['kickstart', `${domain}/${label}`], { timeout: 10_000 })).code === 0
  const ctl: UpkeepCtl = {
    check: async () => parseCheck((await sh('/bin/zsh', [cli, 'update', '--check'], { env, timeout: 90_000 })).out),
    start: async () => {
      if (await kick()) return true
      await ctl.timer() // the job was not loaded: load it (which also runs it once), then make sure it runs
      return kick()
    },
    job: () => {
      const s: JobState = { running: false }
      try {
        const j = JSON.parse(readFileSync(join(app, 'install-state.json'), 'utf8'))
        if (typeof j.last_result === 'string') s.result = j.last_result
        const at = Date.parse(j.last_result_at ?? '')
        if (Number.isFinite(at)) s.resultAt = at
      } catch { /* nothing yet */ }
      try {
        const pid = Number(readFileSync(join(app, '.update-lock', 'pid'), 'utf8'))
        if (pid > 0) { process.kill(pid, 0); s.running = true }
      } catch { /* no update running */ }
      return s
    },
    timer: async () => {
      if (!existsSync(cli)) return 'failed'
      const r = await sh('/bin/zsh', [cli, 'update-timer'], { env, timeout: 60_000 })
      const word = r.out.trim().split('\n').at(-1)?.trim() ?? ''
      return ['current', 'reloaded', 'busy'].includes(word) ? word : 'failed'
    },
  }
  return ctl
}

/** The session's screen and processes, read the way the watchdog reads them (scripts/signals.ts), for GET /busy. */
export function realSessionBusy(tmuxBin: string, name: string): () => Promise<string | null> {
  return async () => {
    const pane = await sh(tmuxBin, ['capture-pane', '-p', '-t', `=${name}:`], { timeout: 5000 })
    if (pane.code !== 0) return null // no session: nothing to cut off
    const root = Number((await sh(tmuxBin, ['display', '-p', '-t', `=${name}:`, '#{pane_pid}'], { timeout: 5000 })).out.trim()) || null
    const ps = await sh('/bin/ps', ['-axo', 'pid=,ppid=,command='], { timeout: 5000 })
    return sessionWorking(pane.out, ps.code === 0 ? parsePs(ps.out) : null, root)
  }
}
