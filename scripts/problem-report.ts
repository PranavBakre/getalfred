// One problem report to the Alfred team: an update failed on this Mac (src/lib/problem-report.ts says what goes and
// what never does). bin/cli problem() runs it after it stayed on, or went back to, the version before:
//
//   node scripts/problem-report.ts --url URL --state DIR --step STEP --from V --to V --root DIR --log PATH[@FROM[-TO]] ...
//
// --root is the failed version's folder (only places inside it are read); each --log is read from BYTE on (where the
// step began) up to TO (where it ended). Prints one line for the update's log: what was sent, or why not.

import { execFileSync } from 'node:child_process'
import { holdBack, readLogArg, remember, sendProblem, signature, type Problem } from '../src/lib/problem-report.ts'

const args = process.argv.slice(2)
const one = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] ?? '' : '' }
const logs = args.flatMap((a, i) => (a === '--log' ? [args[i + 1] ?? ''] : a.startsWith('--log=') ? [a.slice(6)] : [])).filter(Boolean)

const url = one('--url'), state = one('--state'), root = one('--root')
let macos = ''
try { macos = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 }).trim() } catch {}
const text = logs.map(readLogArg).join('\n')
const p: Problem = {
  version: one('--to'),
  from: one('--from'),
  step: one('--step'),
  macos: /^\d{1,2}(?:\.\d{1,2}){0,2}$/.test(macos) ? macos : '',
  chip: process.arch === 'arm64' || process.arch === 'x64' ? process.arch : '',
  node: process.versions.node,
  ...signature(text, root),
}

const held = state ? holdBack(state, p) : 'no state folder'
if (held) {
  console.log(`problem report: not sent (${held})`)
} else {
  const r = await sendProblem(url, p)
  if (r === 'sent') remember(state, p)
  console.log(`problem report: ${r} ${JSON.stringify(p)}`)
}
