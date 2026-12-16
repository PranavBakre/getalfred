// The WhatsApp feature list holds (ported from the owner's own assistant, 16 Dec 2026: "How do we solve this and any
// other feature of WhatsApp once and for all?"). These fail when:
//  - a feature has no working route and is not marked not possible (with its reason);
//  - an action or a lookup exists that no feature points at (an ability nobody can find), or the session's tools don't
//    name it;
//  - Baileys offers a call, a message kind or a chat change that is not on the list: a Baileys update that brings a new
//    WhatsApp feature is noticed here, the day it is installed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { ACTIONS } from '../src/lib/wa-actions.ts'
import { BAILEYS_PLUMBING, WA_FEATURES, waCounts } from '../src/lib/wa-features.ts'
import { READS } from '../src/lib/wa-reads.ts'
import { ACTION_HELP, TOOLS } from '../src/channel.ts'

const sendCheck = TOOLS.find(t => t.name === 'send_check')! as any
const SCHEMA_FIELDS = new Set(Object.keys(sendCheck.inputSchema.properties.items.items.properties))

/** Baileys' own lists, read from its type files (so a new version's additions show up). */
function baileys(): { fn: Set<string>; send: Set<string>; chat: Set<string>; version: string } {
  const req = createRequire(import.meta.url)
  const pkg = req.resolve('@whiskeysockets/baileys/package.json')
  const lib = join(dirname(pkg), 'lib')
  const keys = (src: string) => [...src.matchAll(/^ {4}([A-Za-z0-9_]+)\??:/gm)].map(m => m[1]!)
  const fn = new Set(keys(readFileSync(join(lib, 'Socket/index.d.ts'), 'utf8')))
  const msg = readFileSync(join(lib, 'Types/Message.d.ts'), 'utf8')
  const block = (name: string) => {
    const m = new RegExp(`^(export )?type ${name}(<[^>]*>)? =`, 'm').exec(msg)
    if (!m) throw new Error(`Baileys' Message types have no ${name} any more: update this test`)
    const rest = msg.slice(m.index + m[0].length)
    const next = rest.search(/^(export |type |interface |declare )/m)
    return msg.slice(m.index, m.index + m[0].length + (next < 0 ? rest.length : next))
  }
  const send = new Set(['AnyMediaMessageContent', 'AnyRegularMessageContent', 'AnyMessageContent', 'SharePhoneNumber', 'RequestPhoneNumber', 'Mentionable', 'Contextable', 'Editable', 'ViewOnce']
    .flatMap(n => keys(block(n))))
  const chatSrc = readFileSync(join(lib, 'Types/Chat.d.ts'), 'utf8')
  const ca = chatSrc.indexOf('export type ChatModification =')
  const chat = new Set(keys(chatSrc.slice(ca, chatSrc.indexOf('\nexport ', ca + 10))))
  return { fn, send, chat, version: JSON.parse(readFileSync(pkg, 'utf8')).version }
}

test('every WhatsApp feature has a working route in Alfred, or says in one line why it is not possible', () => {
  const tools = new Set(TOOLS.map(t => t.name))
  const bad: string[] = []
  const ids = new Set<string>()
  for (const f of WA_FEATURES) {
    if (ids.has(f.id)) bad.push(`${f.id}: listed twice`)
    ids.add(f.id)
    if (!f.what?.trim()) bad.push(`${f.id}: no words`)
    if (f.status === 'no') {
      if (!f.why?.trim()) bad.push(`${f.id}: not possible, but no reason`)
      if (f.route) bad.push(`${f.id}: not possible, yet it has a route`)
      continue
    }
    if (!f.route) { bad.push(`${f.id}: no route and not marked not possible`); continue }
    const [kind, name] = f.route.split(':') as [string, string]
    if (kind === 'action') {
      if (!Object.hasOwn(ACTIONS, name)) bad.push(`${f.id}: action ${name} does not exist`)
      else if (!ACTIONS[name]!.features.includes(f.id)) bad.push(`${f.id}: action ${name} does not say it serves this feature`)
      if (f.status !== 'yes') bad.push(`${f.id}: an action changes WhatsApp, so it needs his yes`)
    } else if (kind === 'read') {
      if (!Object.hasOwn(READS, name)) bad.push(`${f.id}: lookup ${name} does not exist`)
      if (f.status !== 'works') bad.push(`${f.id}: a lookup needs no yes`)
    } else if (kind === 'tool') {
      if (!tools.has(name)) bad.push(`${f.id}: tool ${name} does not exist`)
    } else if (kind === 'check') {
      if (!SCHEMA_FIELDS.has(name)) bad.push(`${f.id}: send_check has no field ${name}`)
      if (f.status !== 'yes') bad.push(`${f.id}: a send check needs his yes`)
    } else bad.push(`${f.id}: unknown route ${f.route}`)
  }
  assert.deepEqual(bad, [])
})

test("every action and every lookup is on the feature list (no ability nobody can find), and the session's tools name each one", () => {
  const routes = new Set(WA_FEATURES.map(f => f.route))
  const ids = new Set(WA_FEATURES.map(f => f.id))
  const bad: string[] = []
  const actionField = String(sendCheck.inputSchema.properties.items.items.properties.action.description)
  for (const [name, def] of Object.entries(ACTIONS)) {
    if (!routes.has(`action:${name}`)) bad.push(`action ${name}: no feature points at it`)
    for (const id of def.features) if (!ids.has(id)) bad.push(`action ${name}: feature ${id} is not on the list`)
    if (!new RegExp(`\\b${name}\\b`).test(ACTION_HELP)) bad.push(`action ${name}: missing from ACTION_HELP`)
    if (!new RegExp(`\\b${name}\\b`).test(actionField)) bad.push(`action ${name}: missing from send_check's action field`)
  }
  for (const name of Object.keys(READS)) if (!routes.has(`read:${name}`)) bad.push(`lookup ${name}: no feature points at it`)
  const readTool = TOOLS.find(t => t.name === 'whatsapp_read')!
  for (const name of Object.keys(READS)) if (!new RegExp(`\\b${name}\\b`).test(readTool.description)) bad.push(`lookup ${name}: missing from whatsapp_read's description`)
  // no action duplicates one of Alfred's own doors (group admin, archive / mute / pin)
  for (const own of ['archive', 'unarchive', 'mute', 'unmute', 'pin_chat', 'unpin_chat', 'promote', 'demote', 'add_members', 'rename', 'leave']) if (Object.hasOwn(ACTIONS, own)) bad.push(`action ${own}: Alfred already does this its own way`)
  assert.deepEqual(bad, [])
})

test('every Baileys call, message kind and chat change is on the list (a new WhatsApp feature in a Baileys update fails here)', () => {
  const b = baileys()
  const listed = new Set([...WA_FEATURES.flatMap(f => f.baileys ?? []), ...BAILEYS_PLUMBING])
  const missing = [
    ...[...b.fn].map(x => `fn:${x}`), ...[...b.send].map(x => `send:${x}`), ...[...b.chat].map(x => `chat:${x}`),
  ].filter(t => !listed.has(t))
  assert.deepEqual(missing, [], `Baileys ${b.version} offers these and the feature list does not say what they are: add each to a feature (with a route, or "no" and why) or to BAILEYS_PLUMBING`)
  // and the list names nothing Baileys does not have (a typo would hide a real gap)
  const known = new Set([...[...b.fn].map(x => `fn:${x}`), ...[...b.send].map(x => `send:${x}`), ...[...b.chat].map(x => `chat:${x}`)])
  const unknown = [...listed].filter(t => !known.has(t))
  assert.deepEqual(unknown, [], `named on the list but not in Baileys ${b.version}`)
})

test('the counts', () => {
  const c = waCounts()
  assert.equal(c.works + c.yes + c.no, WA_FEATURES.length)
  assert.ok(c.yes >= 80 && c.works >= 25, JSON.stringify(c))
})
