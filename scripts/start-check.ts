// Does this version start on this Mac? The update runs this before it switches (bin/cli start_check), in place of the
// full tests it used to run on every Mac. The owner, 17 Dec 2026: "Each Mac runs these tests before they accept an
// update, don't you think that's a little too much? And if something breaks, then they should tell us, and we can auto
// fix it." The full tests run before a release is published (scripts/release.sh, and GitHub's run on the tag); twice a
// test that failed for the test's own reasons (a time zone, a frozen date) stopped every Mac from updating.
//
// This loads all of Alfred's code with this Mac's node: the bridge, the channel and every part. Nothing starts (each
// guards its own start). A missing package, a node too old for a line of the code, or a file that does not parse fails
// here in seconds, and the problem report reads the error (src/lib/problem-report.ts). What only shows once it runs
// (the bridge answers and stays up, the settings read) is checked right after the switch, which goes back by itself.

import { readdirSync } from 'node:fs'

// src/lib/history-copy.ts is a child process's script that reads its arguments on load: with none it only prints its
// usage line, so it is loaded too (it is the one part that needs node:sqlite from this Mac's node).
process.argv.length = 2
const root = new URL('..', import.meta.url)
const files = [
  'src/bridge.ts',
  'src/channel.ts',
  ...readdirSync(new URL('src/lib/', root)).filter(f => f.endsWith('.ts')).sort().map(f => `src/lib/${f}`),
]
for (const f of files) await import(new URL(f, root).href)
console.log(`ok: ${files.length} files load`)
process.exit(0) // a part may leave a timer behind on import; nothing here needs to finish
