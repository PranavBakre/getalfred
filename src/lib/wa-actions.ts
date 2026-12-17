// One door for everything else WhatsApp does: a send check item {to, action: "<name>", ...fields}.
//
// Ported from the owner's own assistant (16 Dec 2026, his "How do we solve this and any other feature of WhatsApp once
// and for all?"), adapted to Alfred:
//  - each action is one entry: build() checks it and words it when the check is made (the stored line is what he says
//    yes to, `data` is exactly what is done); run() does it on his yes; `features` names its lines of the WhatsApp
//    feature list (src/lib/wa-features.ts; test/wa-features.test.ts ties the two together);
//  - an action that reaches people says whom (`reach`), so the cold bulk-message guard (src/lib/spam.ts) counts it like
//    any message; one that touches only his own WhatsApp says so (`self`), for his rule "Ask before sending messages";
//  - Alfred's own doors stay as they were: new groups and group changes (admins, members, rename, description, leave)
//    are send check items of their own, archive / mute / pin his chats is tidy_chats, the invite link group_invite_link.
//    The actions here are what those don't cover.
// The gate is unchanged: the session can only put an action up; the bridge does it on his yes, exactly as stored.

import type { ResolvedChat } from './history.ts'
import type { DraftItem, FileInfo } from './store.ts'
import { parseAt } from './reminders.ts'
import { KIND_WORD, kindOf } from './wa-files.ts'

export class ActionError extends Error {}

export type ActionItem = Extract<DraftItem, { kind: 'action' }>
type Key = { remoteJid: string; id: string; fromMe: boolean; participant?: string }

/** What build() may look up synchronously (the same resolver as every send check: WhatsApp on this Mac's chats). */
export type ActionResolver = {
  resolveChat(nameOrRef: string): ResolvedChat
  messageKey(ref: string): { chat: ResolvedChat; key: Key; text: string; ts?: number; type?: number }
}

/** A person as a check names them: his chat with them (its ref: the cold guard looks at it) and their WhatsApp id. */
export type Person = { name: string; jid: string; ref: string }

/** What the bridge looked up before build (files, links, communities, channels, refs from whatsapp_read). */
export type Prepared = {
  file?: FileInfo
  /** per contact: the vCard to send (the number inside it is never shown to him or the session) */
  vcards?: { name: string; vcard: string }[]
  invite?: { code: string; subject: string; jid: string }
  community?: { jid: string; name: string }
  group?: { jid: string; name: string }
  channel?: { jid: string; name: string }
  post?: { jid: string; serverId: string; text: string }
  requests?: { jid: string; name: string; action: 'approve' | 'reject' }[]
  status?: { ref: string; waId: string; poster: string; name: string; text: string; kind: string; mine: boolean; audience?: string[]; chatRef?: string }
  audience?: { people: Person[]; recentDays?: number }
  people?: Person[]
}

/** What run() may use (the bridge, on his yes). */
export type ActionDeps = {
  sock: any
  selfJid: string
  /** a message to someone else, recorded as sent by the bridge (never read back as his) */
  send(jid: string, content: Record<string, unknown>, opts?: Record<string, unknown>): Promise<string | null>
  /** the approved file's bytes: the bridge's own copy, checked against what he was shown */
  readFile(f: FileInfo): Promise<Buffer>
  /**
   * The chat's newest messages from its newest incoming one on (oldest first), for the chat changes WhatsApp ties to
   * them (mark unread, clear, delete): with only an outgoing newest message, WhatsApp needs the range back to the last
   * incoming one.
   */
  lastMessages(jid: string, chatRef: string): Promise<{ key: Key; messageTimestamp: number }[]>
  /** a status posted from here is kept so it can be deleted later (its audience is known only here) */
  rememberStatus?(waId: string, audience: string[], text: string, kind: string): void
  now(): number
}

export type Built = { to: string; chatRef: string; jid: string; name: string; isGroup: boolean; data: Record<string, unknown>; line: string; reach?: { chatRef: string; words: string }[]; self?: true }
export type Ran = { id?: string | null; told?: string }

type Def = {
  /** the feature ids this action serves (wa-features.ts) */
  features: string[]
  build(f: Record<string, any>, r: ActionResolver, p: Prepared, now: number): Built
  run(item: ActionItem, d: ActionDeps): Promise<Ran>
}

// ---- small checks -------------------------------------------------------------------------------------------------

const plainName = (s: string, max = 60) => {
  const t = String(s ?? '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim().replace(/^[\s\p{Cf}>]+/u, '')
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}
const quoteLines = (m: string) => m.split(/\r?\n/).map(l => `> ${l}`).join('\n')
function text(v: unknown, what: string, max = 1000, optional = false): string {
  const t = v == null ? '' : String(v).trim()
  if (!t && !optional) throw new ActionError(`${what} is empty`)
  if ([...t].length > max) throw new ActionError(`${what} is over ${max} characters`)
  return t
}
function pick<T extends string>(v: unknown, what: string, allowed: readonly T[], dflt?: T): T {
  if ((v == null || v === '') && dflt) return dflt
  const s = String(v ?? '').trim().toLowerCase() as T
  if (!allowed.includes(s)) throw new ActionError(`${what} must be one of: ${allowed.join(', ')}`)
  return s
}
function num(v: unknown, what: string, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim())
  if (!Number.isFinite(n) || n < min || n > max) throw new ActionError(`${what} must be a number from ${min} to ${max}`)
  return n
}
/** a time with its offset (never guessed; a date that does not exist is refused, not moved), as ms */
function when(v: unknown, what: string, optional = false): number | null {
  if ((v == null || v === '') && optional) return null
  try { return parseAt(String(v ?? '').trim()) } catch {
    throw new ActionError(`${what} must be a real time with its offset, like 2026-12-20T19:00:00+05:30 (run date +%Y-%m-%dT%H:%M:%S%z first)`)
  }
}
/**
 * A time as a date he can read whenever he reads it ("Sat, 20 Dec, 7:00 pm"): the line is stored when the check is made
 * and shown again later (send_check_again), so never "tomorrow" or a bare time that a midnight would make wrong.
 */
const sayAt = (ms: number) => new Date(ms).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', ...(new Date(ms).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?(am|pm)$/i, m => m.toLowerCase())

function chat(r: ActionResolver, to: unknown, kind: 'any' | 'person' | 'group' = 'any'): ResolvedChat {
  const c = r.resolveChat(text(to, 'to', 200))
  if (kind === 'person' && c.isGroup) throw new ActionError(`"${to}" is a group: this is for a person`)
  if (kind === 'group' && !c.isGroup) throw new ActionError(`"${to}" is not a group`)
  return c
}
const target = (c: ResolvedChat, to: unknown) => ({ to: String(to ?? c.ref), chatRef: c.ref, jid: c.jid, name: c.name, isGroup: c.isGroup })
// someone saved by number (contact_add) is named as new, like in a message's check
const who = (c: { name: string; isGroup: boolean; newContact?: true }) => (c.isGroup ? `the group ${plainName(c.name)}` : `${plainName(c.name)}${c.newContact ? ' (new contact, saved by number)' : ''}`)
/** his own account: nobody else's chat (`self`: with "Ask before sending messages" off, his own ask goes at once) */
const mine = (action: string, extra = '') => ({ to: 'you', chatRef: `self:${action}${extra ? `:${extra}` : ''}`, jid: '', name: 'you', isGroup: false, self: true as const })
/** a one-to-one chat it reaches, for the cold guard (groups are not counted, as for messages) */
const reaches = (c: { ref?: string; chatRef?: string; isGroup: boolean }, words: string) => (c.isGroup ? [] : [{ chatRef: (c.ref ?? c.chatRef)!, words }])
/** a message of his history, and the chat it is in (which must be `to` when given) */
function message(r: ActionResolver, ref: unknown, to: unknown) {
  const m = r.messageKey(text(ref, 'message', 40))
  if (m.type === 14 || m.type === 10) throw new ActionError(`message ${ref} is ${m.type === 14 ? 'a deleted message' : 'a system notice'}: nothing to do on it`)
  if (to != null && to !== '') {
    const c = r.resolveChat(String(to))
    if (c.ref !== m.chat.ref) throw new ActionError(`message ${ref} is not in "${to}" (it is in "${m.chat.name}")`)
  }
  return m
}
const snippet = (t: string) => `"${plainName(t, 60) || '…'}"`
/** a message as he can tell it apart: its words, or (none) whose and when (two photos without words are not the same line) */
function which(m: { key: Key; text: string; ts?: number; chat: { name: string; isGroup: boolean } }, _now: number): string {
  const words = plainName(m.text, 60)
  const at = m.ts ? `, sent ${sayAt(m.ts * 1000)}` : ''
  return words ? `"${words}"${at}` : `a message with no words (a photo, file or sticker) from ${m.key.fromMe ? 'you' : m.chat.isGroup ? 'someone in the group' : plainName(m.chat.name)}${at}`
}
/** WhatsApp answers group and community member changes person by person, without failing: a refusal is an error here */
function everyone(result: unknown, what: string) {
  const bad = (Array.isArray(result) ? result : []).filter((x: any) => x && String(x.status ?? '200') !== '200')
  if (bad.length) throw Object.assign(new Error(`${what}: WhatsApp said no for ${bad.length} of them (code ${[...new Set(bad.map((x: any) => x.status))].join(', ')})`), { maybeDone: (Array.isArray(result) ? result.length : 0) > bad.length })
}

const DISAPPEAR = { off: 0, '24h': 86_400, '7d': 604_800, '90d': 7_776_000 } as const
const DISAPPEAR_WORD = { off: 'off', '24h': '24 hours', '7d': '7 days', '90d': '90 days' } as const

/** chat changes WhatsApp ties to the chat's newest messages */
async function chatChange(d: ActionDeps, item: ActionItem, mod: Record<string, unknown>, needsLast: boolean): Promise<Ran> {
  if (needsLast) {
    const last = await d.lastMessages(item.jid, item.chatRef)
    if (!last.length) throw new Error('could not find the newest message of that chat on this Mac')
    mod = { ...mod, lastMessages: last }
  }
  await need(d, 'chatModify')(mod, item.jid)
  return {}
}
const need = (d: ActionDeps, fn: string) => {
  if (typeof d.sock?.[fn] !== 'function') throw new Error(`this WhatsApp connection can't do that (${fn} is missing)`)
  return d.sock[fn].bind(d.sock)
}
const keyOf = (item: ActionItem) => item.data.key as Key
const fileLine = (f: FileInfo | undefined) => (f ? `${KIND_WORD[kindOf(f)]} ${plainName(f.name, 60)}, shown above` : '')

const PRIVACY: Record<string, { fn: string; words: string; values: Record<string, unknown> }> = {
  last_seen: { fn: 'updateLastSeenPrivacy', words: 'who sees your last seen', values: { everyone: 'all', contacts: 'contacts', contacts_except: 'contact_blacklist', nobody: 'none' } },
  online: { fn: 'updateOnlinePrivacy', words: "who sees when you're online", values: { everyone: 'all', same_as_last_seen: 'match_last_seen' } },
  photo: { fn: 'updateProfilePicturePrivacy', words: 'who sees your profile photo', values: { everyone: 'all', contacts: 'contacts', contacts_except: 'contact_blacklist', nobody: 'none' } },
  status: { fn: 'updateStatusPrivacy', words: 'who sees your status', values: { everyone: 'all', contacts: 'contacts', contacts_except: 'contact_blacklist', nobody: 'none' } },
  read_receipts: { fn: 'updateReadReceiptsPrivacy', words: 'read receipts', values: { on: 'all', off: 'none' } },
  groups: { fn: 'updateGroupsAddPrivacy', words: 'who can add you to groups', values: { everyone: 'all', contacts: 'contacts', contacts_except: 'contact_blacklist' } },
  calls: { fn: 'updateCallPrivacy', words: 'calls from unknown numbers', values: { ring: 'all', silence: 'known' } },
  messages: { fn: 'updateMessagesPrivacy', words: 'who can message you', values: { everyone: 'all', contacts: 'contacts' } },
  link_previews: { fn: 'updateDisableLinkPreviewsPrivacy', words: 'link previews', values: { on: false, off: true } },
}

/** group or community settings: the same four switches */
function settingsBuild(f: Record<string, any>) {
  const data: Record<string, unknown> = {}
  const words: string[] = []
  if (f.send != null) { data.send = pick(f.send, 'send', ['admins', 'everyone'] as const); words.push(`${data.send === 'admins' ? 'only admins' : 'everyone'} can send messages`) }
  if (f.edit_info != null) { data.edit_info = pick(f.edit_info, 'edit_info', ['admins', 'everyone'] as const); words.push(`${data.edit_info === 'admins' ? 'only admins' : 'everyone'} can edit its info`) }
  if (f.add_members != null) { data.add_members = pick(f.add_members, 'add_members', ['admins', 'everyone'] as const); words.push(`${data.add_members === 'admins' ? 'only admins' : 'everyone'} can add members`) }
  if (f.approve_joins != null) { data.approve_joins = pick(f.approve_joins === true ? 'on' : f.approve_joins === false ? 'off' : f.approve_joins, 'approve_joins', ['on', 'off'] as const); words.push(`new members ${data.approve_joins === 'on' ? "need an admin's approval" : 'join without approval'}`) }
  return { data, words }
}
async function settingsRun(d: ActionDeps, jid: string, data: Record<string, any>, prefix: 'group' | 'community') {
  if (data.send) await need(d, `${prefix}SettingUpdate`)(jid, data.send === 'admins' ? 'announcement' : 'not_announcement')
  if (data.edit_info) await need(d, `${prefix}SettingUpdate`)(jid, data.edit_info === 'admins' ? 'locked' : 'unlocked')
  if (data.add_members) await need(d, `${prefix}MemberAddMode`)(jid, data.add_members === 'admins' ? 'admin_add' : 'all_member_add')
  if (data.approve_joins) await need(d, `${prefix}JoinApprovalMode`)(jid, data.approve_joins)
  if (data.disappearing != null) await need(d, `${prefix}ToggleEphemeral`)(jid, data.disappearing)
}
const requestsLine = (rq: { name: string; action: string }[]) => {
  const a = rq.filter(x => x.action === 'approve').map(x => plainName(x.name)), j = rq.filter(x => x.action === 'reject').map(x => plainName(x.name))
  return [a.length ? `let in ${a.join(', ')}` : '', j.length ? `turn away ${j.join(', ')}` : ''].filter(Boolean).join('; ')
}
async function requestsRun(d: ActionDeps, fn: string, jid: string, rq: { jid: string; action: 'approve' | 'reject' }[]) {
  for (const act of ['approve', 'reject'] as const) {
    const jids = rq.filter(x => x.action === act).map(x => x.jid)
    if (jids.length) everyone(await need(d, fn)(jid, jids, act), act === 'approve' ? 'letting them in' : 'turning them away')
  }
}
const community = (p: Prepared) => {
  if (!p.community) throw new ActionError('community: its exact name (whatsapp_read communities lists them)')
  return { to: p.community.name, chatRef: `community:${p.community.jid}`, jid: p.community.jid, name: p.community.name, isGroup: true }
}
const chan = (p: Prepared) => {
  if (!p.channel) throw new ActionError('channel: its link (https://whatsapp.com/channel/...) or a channel ref from whatsapp_read')
  return { to: p.channel.name, chatRef: `channel:${p.channel.jid}`, jid: p.channel.jid, name: p.channel.name, isGroup: false }
}
/** a photo or video for a status, a channel post or a profile picture */
const picture = (f: FileInfo | undefined, kinds: string[], what: string) => {
  if (f && !kinds.includes(kindOf(f))) throw new ActionError(what)
  return f
}

export const ACTIONS: Record<string, Def> = {
  // ---- messages of other kinds ----
  contact_card: {
    features: ['contact_card'],
    build(f, r, p) {
      const c = chat(r, f.to)
      if (!p.vcards?.length) throw new ActionError('contacts: give the exact chat names of the people whose cards go')
      const names = p.vcards.map(v => plainName(v.name)).join(', ')
      return { ...target(c, f.to), data: { vcards: p.vcards }, line: `📇 To ${who(c)}: the contact card${p.vcards.length > 1 ? 's' : ''} of ${names}`, reach: reaches(c, `contact card ${names}`) }
    },
    async run(item, d) {
      const v = item.data.vcards as { name: string; vcard: string }[]
      return { id: await d.send(item.jid, { contacts: { displayName: v.length === 1 ? v[0]!.name : `${v.length} contacts`, contacts: v.map(x => ({ displayName: x.name, vcard: x.vcard })) } }) }
    },
  },
  location: {
    features: ['location'],
    build(f, r) {
      const c = chat(r, f.to)
      const lat = num(f.latitude, 'latitude', -90, 90), lng = num(f.longitude, 'longitude', -180, 180)
      const name = text(f.name, 'name', 100, true), address = text(f.address, 'address', 200, true)
      return { ...target(c, f.to), data: { lat, lng, name, address }, line: `📍 To ${who(c)}: a location, ${name ? `"${plainName(name)}" ` : ''}${address ? `(${plainName(address, 80)}) ` : ''}at ${lat.toFixed(5)}, ${lng.toFixed(5)}`, reach: reaches(c, `location ${name} ${address} ${lat} ${lng}`) }
    },
    async run(item, d) {
      const x = item.data as any
      return { id: await d.send(item.jid, { location: { degreesLatitude: x.lat, degreesLongitude: x.lng, ...(x.name ? { name: x.name } : {}), ...(x.address ? { address: x.address } : {}) } }) }
    },
  },
  poll: {
    features: ['poll'],
    build(f, r) {
      const c = chat(r, f.to)
      const question = text(f.question, 'question', 255)
      const options = (Array.isArray(f.options) ? f.options : []).map((o: unknown) => text(o, 'an option', 100))
      if (options.length < 2 || options.length > 12) throw new ActionError('a poll needs 2 to 12 options')
      if (new Set(options.map((o: string) => o.toLowerCase())).size !== options.length) throw new ActionError('two options are the same')
      const multiple = f.multiple === true
      // every word as it goes (he says yes to the options in full, never shortened ones)
      return { ...target(c, f.to), data: { question, options, multiple }, line: `📊 Poll in ${who(c)}: "${plainName(question, 255)}" (${options.map((o: string) => plainName(o, 100)).join(' / ')}), ${multiple ? 'several answers allowed' : 'one answer each'}`, reach: reaches(c, `poll ${question} ${options.join(' ')}`) }
    },
    async run(item, d) {
      const x = item.data as any
      return { id: await d.send(item.jid, { poll: { name: x.question, values: x.options, selectableCount: x.multiple ? 0 : 1 } }) }
    },
  },
  event: {
    features: ['event'],
    build(f, r, _p, now) {
      const c = chat(r, f.to)
      const name = text(f.name, 'name', 100)
      const start = when(f.start, 'start')!
      const end = when(f.end, 'end', true)
      if (end != null && end <= start) throw new ActionError('end must be after start')
      const description = text(f.description, 'description', 500, true)
      const place = text(f.place, 'place', 200, true)
      const call = f.call == null || f.call === '' ? null : pick(f.call, 'call', ['audio', 'video'] as const)
      return {
        ...target(c, f.to), data: { name, start, end, description, place, call },
        line: `📅 Event in ${who(c)}: "${plainName(name, 100)}", ${sayAt(start)}${end ? ` to ${sayAt(end)}` : ''}${place ? `, at ${plainName(place, 80)}` : ''}${call ? `, with a WhatsApp ${call} call` : ''}${description ? `\n${quoteLines(description)}` : ''}`,
        reach: reaches(c, `event ${name} ${description}`),
      }
    },
    async run(item, d) {
      const x = item.data as any
      return { id: await d.send(item.jid, { event: { name: x.name, startDate: new Date(x.start), ...(x.end ? { endDate: new Date(x.end) } : {}), ...(x.description ? { description: x.description } : {}), ...(x.place ? { location: { name: x.place } } : {}), ...(x.call ? { call: x.call } : {}) } }) }
    },
  },
  group_invite_card: {
    features: ['group_invite_card'],
    build(f, r, p) {
      const c = chat(r, f.to)
      if (!p.invite) throw new ActionError('group: the exact name of the group whose invite goes')
      return { ...target(c, f.to), data: { invite: p.invite }, line: `🔗 To ${who(c)}: an invite card to the group ${plainName(p.invite.subject)}`, reach: reaches(c, `invite ${p.invite.subject}`) }
    },
    async run(item, d) {
      const i = item.data.invite as any
      return { id: await d.send(item.jid, { groupInvite: { inviteCode: i.code, inviteExpiration: Math.floor(d.now() / 1000) + 3 * 86_400, text: `Join ${i.subject}`, jid: i.jid, subject: i.subject } }) }
    },
  },
  share_number: {
    features: ['share_number'],
    build(f, r) { const c = chat(r, f.to, 'person'); return { ...target(c, f.to), data: {}, line: `Share your phone number with ${who(c)}`, reach: reaches(c, 'share my phone number') } },
    async run(item, d) { return { id: await d.send(item.jid, { sharePhoneNumber: true }) } },
  },
  request_number: {
    features: ['request_number'],
    build(f, r) { const c = chat(r, f.to, 'person'); return { ...target(c, f.to), data: {}, line: `Ask ${who(c)} for their phone number`, reach: reaches(c, 'ask for their phone number') } },
    async run(item, d) { return { id: await d.send(item.jid, { requestPhoneNumber: true }) } },
  },
  // ---- his own messages ----
  edit: {
    features: ['edit'],
    build(f, r, _p, now) {
      const m = message(r, f.message, f.to)
      if (!m.key.fromMe) throw new ActionError('only his own messages can be edited')
      if (m.ts && now / 1000 - m.ts > 15 * 60) throw new ActionError('WhatsApp lets a message be edited for 15 minutes; that one is older')
      const t = text(f.text, 'text', 2000)
      // new words in their chat: counted by the cold guard like a message (ten openers edited into one pitch are bulk too)
      return { ...target(m.chat, f.to), data: { key: m.key, text: t }, line: `✏️ Edit your message to ${who(m.chat)}: ${snippet(m.text)} becomes:\n${quoteLines(t)}`, reach: reaches(m.chat, t) }
    },
    async run(item, d) { return { id: await d.send(item.jid, { text: item.data.text as string, edit: keyOf(item) }) } },
  },
  delete: {
    features: ['delete_everyone'],
    build(f, r, _p, now) {
      const m = message(r, f.message, f.to)
      if (!m.key.fromMe && !m.chat.isGroup) throw new ActionError("someone else's message can only be deleted for everyone in a group he is an admin of")
      if (m.key.fromMe && m.ts && now / 1000 - m.ts > 2 * 86_400) throw new ActionError('WhatsApp lets a message be deleted for everyone for about two days; that one is older (delete_for_me still works)')
      return { ...target(m.chat, f.to), data: { key: m.key }, line: `🗑 Delete for everyone in ${who(m.chat)}: ${m.key.fromMe ? 'your' : 'their'} message ${which(m, now)}` }
    },
    async run(item, d) { return { id: await d.send(item.jid, { delete: keyOf(item) }) } },
  },
  delete_for_me: {
    features: ['delete_me'],
    build(f, r, _p, now) {
      const m = message(r, f.message, f.to)
      return { ...target(m.chat, f.to), data: { key: m.key, ts: m.ts ?? 0 }, line: `🗑 Delete for you only, in ${who(m.chat)}: ${which(m, now)} (they still see it)` }
    },
    async run(item, d) { return chatChange(d, item, { deleteForMe: { deleteMedia: false, key: keyOf(item), timestamp: Number(item.data.ts) * 1000 } }, false) },
  },
  unreact: {
    features: ['unreact'],
    build(f, r) {
      const m = message(r, f.message, f.to)
      return { ...target(m.chat, f.to), data: { key: m.key }, line: `Take back your reaction on ${snippet(m.text)} in ${who(m.chat)}` }
    },
    async run(item, d) { return { id: await d.send(item.jid, { react: { text: '', key: keyOf(item) } }) } },
  },
  pin_message: {
    features: ['pin_message'],
    build(f, r, _p, now) {
      const m = message(r, f.message, f.to)
      const dur = pick(f.for, 'for', ['24h', '7d', '30d'] as const, '7d')
      return { ...target(m.chat, f.to), data: { key: m.key, time: { '24h': 86_400, '7d': 604_800, '30d': 2_592_000 }[dur] }, line: `📌 Pin in ${who(m.chat)} for ${{ '24h': '24 hours', '7d': '7 days', '30d': '30 days' }[dur]}: ${which(m, now)}`, reach: reaches(m.chat, 'pinned a message') }
    },
    // PinInChat.Type.PIN_FOR_ALL = 1 (Baileys' proto; named here so this file needs no Baileys import)
    async run(item, d) { return { id: await d.send(item.jid, { pin: keyOf(item), type: 1, time: item.data.time }) } },
  },
  unpin_message: {
    features: ['unpin_message'],
    build(f, r, _p, now) {
      const m = message(r, f.message, f.to)
      return { ...target(m.chat, f.to), data: { key: m.key }, line: `Unpin in ${who(m.chat)}: ${which(m, now)}`, reach: reaches(m.chat, 'unpinned a message') }
    },
    async run(item, d) { return { id: await d.send(item.jid, { pin: keyOf(item), type: 2 }) } }, // UNPIN_FOR_ALL
  },
  star: {
    features: ['star'],
    build(f, r, _p, now) { const m = message(r, f.message, f.to); return { ...target(m.chat, f.to), data: { key: m.key }, line: `⭐ Star ${which(m, now)} in ${who(m.chat)}` } },
    async run(item, d) { const k = keyOf(item); await need(d, 'star')(item.jid, [{ id: k.id, fromMe: k.fromMe }], true); return {} },
  },
  unstar: {
    features: ['unstar'],
    build(f, r, _p, now) { const m = message(r, f.message, f.to); return { ...target(m.chat, f.to), data: { key: m.key }, line: `Unstar ${which(m, now)} in ${who(m.chat)}` } },
    async run(item, d) { const k = keyOf(item); await need(d, 'star')(item.jid, [{ id: k.id, fromMe: k.fromMe }], false); return {} },
  },
  // ---- chats (archive, mute and pin are tidy_chats) ----
  mark_unread: {
    features: ['mark_unread'],
    build(f, r) { const c = chat(r, f.to); return { ...target(c, f.to), data: {}, line: `Mark the chat with ${who(c)} unread` } },
    async run(item, d) { return chatChange(d, item, { markRead: false }, true) },
  },
  clear_chat: {
    features: ['clear_chat'],
    build(f, r) { const c = chat(r, f.to); return { ...target(c, f.to), data: {}, line: `🧹 Clear every message in the chat with ${who(c)} (on all your devices; it can't be undone)` } },
    async run(item, d) { return chatChange(d, item, { clear: true }, true) },
  },
  delete_chat: {
    features: ['delete_chat'],
    build(f, r) { const c = chat(r, f.to); return { ...target(c, f.to), data: {}, line: `🗑 Delete the chat with ${who(c)} (on all your devices; it can't be undone)` } },
    async run(item, d) { return chatChange(d, item, { delete: true }, true) },
  },
  disappearing: {
    features: ['disappearing'],
    build(f, r) {
      const c = chat(r, f.to)
      const k = pick(f.for, 'for', ['off', '24h', '7d', '90d'] as const)
      return { ...target(c, f.to), data: { secs: DISAPPEAR[k] }, line: `⏱ Disappearing messages in ${who(c)}: ${DISAPPEAR_WORD[k]}${k === 'off' ? '' : ' (everyone in the chat is told)'}`, reach: reaches(c, `disappearing messages ${k}`) }
    },
    async run(item, d) {
      const s = Number(item.data.secs)
      if (item.isGroup) { await need(d, 'groupToggleEphemeral')(item.jid, s); return {} }
      return { id: await d.send(item.jid, { disappearingMessagesInChat: s || false }) }
    },
  },
  default_disappearing: {
    features: ['default_disappearing'],
    build(f) { const k = pick(f.for, 'for', ['off', '24h', '7d', '90d'] as const); return { ...mine('default_disappearing'), data: { secs: DISAPPEAR[k] }, line: `⏱ Disappearing messages for every new chat you start: ${DISAPPEAR_WORD[k]}` } },
    async run(item, d) { await need(d, 'updateDefaultDisappearingMode')(Number(item.data.secs)); return {} },
  },
  limit_sharing: {
    features: ['limit_sharing'],
    build(f, r) {
      const c = chat(r, f.to)
      const on = f.on !== false
      return { ...target(c, f.to), data: { on }, line: `🔒 Advanced chat privacy in ${who(c)}: ${on ? 'on (nobody can export the chat or save its media)' : 'off'}`, reach: reaches(c, `advanced chat privacy ${on ? 'on' : 'off'}`) }
    },
    async run(item, d) { return { id: await d.send(item.jid, { limitSharing: item.data.on === true }) } },
  },
  // ---- people ----
  save_contact: {
    features: ['save_contact'],
    build(f, r) {
      const c = chat(r, f.to, 'person')
      const name = text(f.name, 'name', 100)
      return { ...target(c, f.to), data: { name }, line: `👤 Save ${plainName(c.name)} in your phone's contacts as "${plainName(name)}"` }
    },
    async run(item, d) {
      const name = String(item.data.name)
      await need(d, 'addOrEditContact')(item.jid, { fullName: name, firstName: name.split(' ')[0], saveOnPrimaryAddressbook: true })
      return {}
    },
  },
  remove_contact: {
    features: ['remove_contact'],
    build(f, r) { const c = chat(r, f.to, 'person'); return { ...target(c, f.to), data: {}, line: `Remove ${plainName(c.name)} from your phone's contacts (the chat stays)` } },
    async run(item, d) { await need(d, 'removeContact')(item.jid); return {} },
  },
  block: {
    features: ['block'],
    build(f, r) { const c = chat(r, f.to, 'person'); return { ...target(c, f.to), data: {}, line: `🚫 Block ${plainName(c.name)} (they can't message or call you)` } },
    async run(item, d) { await need(d, 'updateBlockStatus')(item.jid, 'block'); return {} },
  },
  unblock: {
    features: ['unblock'],
    build(f, r) { const c = chat(r, f.to, 'person'); return { ...target(c, f.to), data: {}, line: `Unblock ${plainName(c.name)}` } },
    async run(item, d) { await need(d, 'updateBlockStatus')(item.jid, 'unblock'); return {} },
  },
  // ---- status ----
  status: {
    features: ['status_post'],
    build(f, _r, p, now) {
      const file = picture(p.file, ['image', 'video'], 'a status can be words, a photo or a video')
      const words = text(f.text, 'text', 700, !!file)
      const aud = p.audience
      if (!aud?.people.length) throw new ActionError('audience: give the exact chat names of the people who see it, or {recent_days: N} for everyone he chatted with in the last N days')
      const color = f.color == null || f.color === '' ? null : text(f.color, 'color', 7)
      if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new ActionError('color must look like #1f6feb')
      const n = aud.people.length
      // he sees exactly who gets it: every name, or (for a whole period) the rule and the count
      const them = aud.recentDays ? `everyone you chatted with in the last ${aud.recentDays} days who has written to you (${n} ${n === 1 ? 'person' : 'people'})` : `${n === 1 ? '' : `${n} people: `}${aud.people.map(x => plainName(x.name, 40)).join(', ')}`
      return {
        to: 'your status', chatRef: `status:${now}`, jid: 'status@broadcast', name: 'your status', isGroup: false,
        data: { text: words, file, audience: aud.people.map(x => x.jid), color },
        line: `🟢 Status for ${them}:${file ? ` the ${fileLine(file)}${words ? ', with the words' : ''}` : ''}${words ? `\n${quoteLines(words)}` : ''}`,
        // a status lands in each of their status lists: the cold guard counts every one of them
        reach: aud.people.map(x => ({ chatRef: x.ref, words: `status ${words} ${file?.name ?? ''}`.trim() })),
      }
    },
    async run(item, d) {
      const x = item.data as any
      const f = x.file as FileInfo | undefined
      const content: Record<string, unknown> = f
        ? { [kindOf(f) === 'image' ? 'image' : 'video']: await d.readFile(f), ...(x.text ? { caption: x.text } : {}) }
        : { text: x.text }
      const id = await d.send('status@broadcast', content, { statusJidList: [...x.audience, d.selfJid], broadcast: true, ...(x.color && !f ? { backgroundColor: x.color, font: 1 } : {}) })
      if (id) d.rememberStatus?.(id, x.audience, String(x.text ?? ''), f ? kindOf(f) : 'text')
      return { id }
    },
  },
  status_reply: {
    features: ['status_reply'],
    build(f, _r, p) {
      const s = p.status
      if (!s || s.mine) throw new ActionError("status: a status ref from whatsapp_read statuses (someone else's)")
      const t = text(f.text, 'text', 2000)
      const chatRef = s.chatRef ?? `jid:${s.poster}`
      return { to: s.name, chatRef, jid: s.poster, name: s.name, isGroup: false, data: { status: s, text: t }, line: `💬 To ${plainName(s.name)}, replying to their status ${snippet(s.text || `[${s.kind}]`)}:\n${quoteLines(t)}`, reach: [{ chatRef, words: t }] }
    },
    async run(item, d) {
      const s = item.data.status as any
      const quoted = { key: { remoteJid: 'status@broadcast', id: s.waId, fromMe: false, participant: s.poster }, message: s.kind === 'image' ? { imageMessage: { caption: s.text } } : s.kind === 'video' ? { videoMessage: { caption: s.text } } : { conversation: s.text } }
      return { id: await d.send(item.jid, { text: String(item.data.text) }, { quoted }) }
    },
  },
  delete_status: {
    features: ['status_delete'],
    build(_f, _r, p) {
      const s = p.status
      if (!s?.mine || !s.audience?.length) throw new ActionError('only a status posted from here can be deleted from here (its audience is known); one posted from his phone is deleted there')
      return { to: 'your status', chatRef: `status:${s.ref}`, jid: 'status@broadcast', name: 'your status', isGroup: false, data: { status: s }, line: `🗑 Delete your status ${snippet(s.text || `[${s.kind}]`)} for the ${s.audience.length} ${s.audience.length === 1 ? 'person' : 'people'} who got it` }
    },
    async run(item, d) {
      const s = item.data.status as any
      return { id: await d.send('status@broadcast', { delete: { remoteJid: 'status@broadcast', id: s.waId, fromMe: true } }, { statusJidList: [...s.audience, d.selfJid], broadcast: true }) }
    },
  },
  // ---- his profile and privacy ----
  profile_name: {
    features: ['profile_name'],
    build(f) { const name = text(f.name, 'name', 25); return { ...mine('profile_name'), data: { name }, line: `👤 Change your WhatsApp name to "${plainName(name)}"` } },
    async run(item, d) { await need(d, 'updateProfileName')(String(item.data.name)); return {} },
  },
  profile_about: {
    features: ['profile_about'],
    build(f) { const about = text(f.text, 'text', 139); return { ...mine('profile_about'), data: { about }, line: `Change your about line to:\n${quoteLines(about)}` } },
    async run(item, d) { await need(d, 'updateProfileStatus')(String(item.data.about)); return {} },
  },
  profile_photo: {
    features: ['profile_photo'],
    build(_f, _r, p) {
      if (!p.file || kindOf(p.file) !== 'image') throw new ActionError('file: a photo (jpg or png) for the profile photo')
      return { ...mine('profile_photo'), data: { file: p.file }, line: `🖼 Change your profile photo to the ${fileLine(p.file)}` }
    },
    async run(item, d) { await need(d, 'updateProfilePicture')(d.selfJid, await d.readFile(item.data.file as FileInfo)); return {} },
  },
  remove_profile_photo: {
    features: ['remove_profile_photo'],
    build() { return { ...mine('remove_profile_photo'), data: {}, line: 'Remove your profile photo' } },
    async run(_item, d) { await need(d, 'removeProfilePicture')(d.selfJid); return {} },
  },
  privacy: {
    features: ['status_privacy', 'privacy_last_seen', 'privacy_online', 'privacy_photo', 'privacy_read_receipts', 'privacy_groups', 'privacy_calls', 'privacy_messages', 'privacy_link_previews'],
    build(f) {
      const setting = pick(f.setting, 'setting', Object.keys(PRIVACY))
      const def = PRIVACY[setting]!
      const value = pick(f.value, 'value', Object.keys(def.values))
      return { ...mine('privacy', setting), data: { setting, value }, line: `🔐 Privacy, ${def.words}: ${value.replace(/_/g, ' ')}` }
    },
    async run(item, d) {
      const def = PRIVACY[String(item.data.setting)]!
      await need(d, def.fn)(def.values[String(item.data.value)])
      return {}
    },
  },
  // ---- groups (Alfred's own group admin covers admins, members, rename, description and leaving) ----
  revoke_invite: {
    features: ['group_revoke_link'],
    build(f, r) { const c = chat(r, f.to, 'group'); return { ...target(c, f.to), data: {}, line: `🔗 Reset the invite link of the group ${plainName(c.name)} (the old link stops working)` } },
    async run(item, d) { const code = await need(d, 'groupRevokeInvite')(item.jid); return { told: code ? `New invite link: https://chat.whatsapp.com/${code}` : undefined } },
  },
  join_group: {
    features: ['group_join'],
    build(_f, _r, p) {
      if (!p.invite) throw new ActionError('link: a group invite link (https://chat.whatsapp.com/...)')
      return { to: p.invite.subject, chatRef: `join:${p.invite.code}`, jid: p.invite.jid, name: p.invite.subject, isGroup: true, data: { code: p.invite.code }, line: `➕ Join the group ${plainName(p.invite.subject)} with its invite link` }
    },
    async run(item, d) { await need(d, 'groupAcceptInvite')(String(item.data.code)); return {} },
  },
  group_settings: {
    features: ['group_settings'],
    build(f, r) {
      const c = chat(r, f.to, 'group')
      const { data, words } = settingsBuild(f)
      if (!words.length) throw new ActionError('give send, edit_info, add_members or approve_joins')
      return { ...target(c, f.to), data, line: `⚙️ In the group ${plainName(c.name)}: ${words.join('; ')}` }
    },
    async run(item, d) { await settingsRun(d, item.jid, item.data, 'group'); return {} },
  },
  join_requests: {
    features: ['group_requests'],
    build(f, r, p) {
      const c = chat(r, f.to, 'group')
      if (!p.requests?.length) throw new ActionError('approve / reject: request refs from whatsapp_read join_requests')
      return { ...target(c, f.to), data: { requests: p.requests }, line: `In the group ${plainName(c.name)}: ${requestsLine(p.requests)}` }
    },
    async run(item, d) { await requestsRun(d, 'groupRequestParticipantsUpdate', item.jid, item.data.requests as any); return {} },
  },
  group_photo: {
    features: ['group_photo'],
    build(f, r, p) {
      const c = chat(r, f.to, 'group')
      if (f.remove === true) return { ...target(c, f.to), data: { remove: true }, line: `Remove the photo of the group ${plainName(c.name)}` }
      if (!p.file || kindOf(p.file) !== 'image') throw new ActionError('file: a photo (jpg or png), or remove: true')
      return { ...target(c, f.to), data: { file: p.file }, line: `🖼 New photo for the group ${plainName(c.name)}: the ${fileLine(p.file)}` }
    },
    async run(item, d) {
      if (item.data.remove) await need(d, 'removeProfilePicture')(item.jid)
      else await need(d, 'updateProfilePicture')(item.jid, await d.readFile(item.data.file as FileInfo))
      return {}
    },
  },
  member_tag: {
    features: ['group_member_tag'],
    build(f, r) { const c = chat(r, f.to, 'group'); const tag = text(f.tag, 'tag', 30, true); return { ...target(c, f.to), data: { tag }, line: tag ? `🏷 Your member tag in ${plainName(c.name)}: "${plainName(tag)}"` : `Remove your member tag in ${plainName(c.name)}` } },
    async run(item, d) { await need(d, 'updateMemberLabel')(item.jid, String(item.data.tag)); return {} },
  },
  // ---- communities ----
  community_create: {
    features: ['community_create'],
    build(f) { const name = text(f.name, 'name', 100); const about = text(f.description, 'description', 2048, true); return { to: name, chatRef: `newcommunity:${name.toLowerCase()}`, jid: '', name, isGroup: true, data: { name, about }, line: `🏘 New community: ${plainName(name, 100)}${about ? `\n${quoteLines(about)}` : ''}` } },
    async run(item, d) { const m = await need(d, 'communityCreate')(String(item.data.name), String(item.data.about ?? '')); return { id: m?.id ?? null } },
  },
  community_create_group: {
    features: ['community_create_group'],
    build(f, _r, p) {
      const base = community(p)
      const name = text(f.name, 'name', 100)
      const people = p.people ?? []
      return { ...base, data: { name, members: people.map(x => x.jid) }, line: `New group ${plainName(name)} in the community ${plainName(base.name)}${people.length ? `, with ${people.map(x => plainName(x.name)).join(', ')}` : ''}`, reach: people.map(x => ({ chatRef: x.ref, words: `community group ${name}` })) }
    },
    async run(item, d) { const m = await need(d, 'communityCreateGroup')(String(item.data.name), item.data.members as string[], item.jid); return { id: m?.id ?? null } },
  },
  community_link: {
    features: ['community_link'],
    build(f, _r, p) {
      const base = community(p)
      if (!p.group) throw new ActionError('group: the exact name of the group')
      const remove = f.remove === true
      return { ...base, data: { group: p.group.jid, remove }, line: `${remove ? 'Take' : 'Add'} the group ${plainName(p.group.name)} ${remove ? 'out of' : 'to'} the community ${plainName(base.name)}` }
    },
    async run(item, d) { await need(d, item.data.remove ? 'communityUnlinkGroup' : 'communityLinkGroup')(String(item.data.group), item.jid); return {} },
  },
  community_edit: {
    features: ['community_edit'],
    build(f, _r, p) {
      const base = community(p)
      const name = f.name == null ? null : text(f.name, 'name', 100)
      const about = f.description == null ? null : text(f.description, 'description', 2048, true)
      if (name == null && about == null) throw new ActionError('give name or description')
      return { ...base, data: { name, about }, line: `In the community ${plainName(base.name)}: ${[name != null ? `rename it to "${plainName(name, 100)}"` : '', about != null ? (about ? 'a new description' : 'clear the description') : ''].filter(Boolean).join('; ')}${about ? `\n${quoteLines(about)}` : ''}` }
    },
    async run(item, d) {
      if (item.data.name != null) await need(d, 'communityUpdateSubject')(item.jid, String(item.data.name))
      if (item.data.about != null) await need(d, 'communityUpdateDescription')(item.jid, String(item.data.about) || undefined)
      return {}
    },
  },
  community_members: {
    features: ['community_members'],
    build(f, _r, p) {
      const base = community(p)
      const act = pick(f.change, 'change', ['add', 'remove', 'promote', 'demote'] as const)
      if (!p.people?.length) throw new ActionError('people: the exact chat names of the people')
      const words = { add: 'Add to', remove: 'Remove from', promote: 'Make admin in', demote: 'Remove admin in' }[act]
      return { ...base, data: { act, people: p.people.map(x => x.jid) }, line: `${words} the community ${plainName(base.name)}: ${p.people.map(x => plainName(x.name)).join(', ')}`, reach: act === 'add' ? p.people.map(x => ({ chatRef: x.ref, words: `community ${base.name}` })) : [] }
    },
    async run(item, d) { everyone(await need(d, 'communityParticipantsUpdate')(item.jid, item.data.people as string[], String(item.data.act)), 'the change'); return {} },
  },
  community_settings: {
    features: ['community_settings'],
    build(f, _r, p) {
      const base = community(p)
      const { data, words } = settingsBuild(f)
      if (f.disappearing != null) { const k = pick(f.disappearing, 'disappearing', ['off', '24h', '7d', '90d'] as const); data.disappearing = DISAPPEAR[k]; words.push(`disappearing messages ${DISAPPEAR_WORD[k]}`) }
      if (!words.length) throw new ActionError('give send, edit_info, add_members, approve_joins or disappearing')
      return { ...base, data, line: `⚙️ In the community ${plainName(base.name)}: ${words.join('; ')}` }
    },
    async run(item, d) { await settingsRun(d, item.jid, item.data, 'community'); return {} },
  },
  community_invite: {
    features: ['community_invite'],
    build(_f, _r, p) { const base = community(p); return { ...base, data: {}, line: `🔗 Reset the invite link of the community ${plainName(base.name)} (the old link stops working)` } },
    async run(item, d) { const code = await need(d, 'communityRevokeInvite')(item.jid); return { told: code ? `New invite link: https://chat.whatsapp.com/${code}` : undefined } },
  },
  community_join: {
    features: ['community_join'],
    build(_f, _r, p) {
      if (!p.invite) throw new ActionError('link: a community invite link (https://chat.whatsapp.com/...)')
      return { to: p.invite.subject, chatRef: `join:${p.invite.code}`, jid: p.invite.jid, name: p.invite.subject, isGroup: true, data: { code: p.invite.code }, line: `➕ Join the community ${plainName(p.invite.subject)} with its invite link` }
    },
    async run(item, d) { await need(d, 'communityAcceptInvite')(String(item.data.code)); return {} },
  },
  community_requests: {
    features: ['community_requests'],
    build(_f, _r, p) {
      const base = community(p)
      if (!p.requests?.length) throw new ActionError('approve / reject: request refs from whatsapp_read community_requests')
      return { ...base, data: { requests: p.requests }, line: `In the community ${plainName(base.name)}: ${requestsLine(p.requests)}` }
    },
    async run(item, d) { await requestsRun(d, 'communityRequestParticipantsUpdate', item.jid, item.data.requests as any); return {} },
  },
  community_leave: {
    features: ['community_leave'],
    build(_f, _r, p) { const base = community(p); return { ...base, data: {}, line: `Leave the community ${plainName(base.name)} (and its groups)` } },
    async run(item, d) { await need(d, 'communityLeave')(item.jid); return {} },
  },
  // ---- channels ----
  channel_follow: {
    features: ['channel_follow'],
    build(f, _r, p) { const base = chan(p); const un = f.unfollow === true; return { ...base, data: { un }, line: `${un ? 'Unfollow' : 'Follow'} the channel ${plainName(base.name)}` } },
    async run(item, d) { await need(d, item.data.un ? 'newsletterUnfollow' : 'newsletterFollow')(item.jid); return {} },
  },
  channel_mute: {
    features: ['channel_mute'],
    build(f, _r, p) { const base = chan(p); const un = f.unmute === true; return { ...base, data: { un }, line: `${un ? 'Unmute' : 'Mute'} the channel ${plainName(base.name)}` } },
    async run(item, d) { await need(d, item.data.un ? 'newsletterUnmute' : 'newsletterMute')(item.jid); return {} },
  },
  channel_react: {
    features: ['channel_react'],
    build(f, _r, p) {
      const base = chan(p)
      if (!p.post) throw new ActionError('post: a post ref from whatsapp_read channel_posts')
      const emoji = String(f.emoji ?? '').trim()
      if (emoji && (emoji.length > 8 || /[\p{L}\p{N}]/u.test(emoji))) throw new ActionError('emoji must be a single emoji ("" takes a reaction back)')
      return { ...base, data: { serverId: p.post.serverId, emoji }, line: `${emoji || 'Take back your reaction'} ${emoji ? 'on' : 'from'} the post ${snippet(p.post.text)} in the channel ${plainName(base.name)}` }
    },
    async run(item, d) { await need(d, 'newsletterReactMessage')(item.jid, String(item.data.serverId), String(item.data.emoji) || undefined); return {} },
  },
  channel_create: {
    features: ['channel_create'],
    build(f) { const name = text(f.name, 'name', 100); const about = text(f.description, 'description', 2048, true); return { to: name, chatRef: `newchannel:${name.toLowerCase()}`, jid: '', name, isGroup: false, data: { name, about }, line: `📣 New channel: ${plainName(name, 100)}${about ? `\n${quoteLines(about)}` : ''}` } },
    async run(item, d) { const m = await need(d, 'newsletterCreate')(String(item.data.name), String(item.data.about ?? '') || undefined); return { told: m?.invite ? `Its link: https://whatsapp.com/channel/${m.invite}` : undefined } },
  },
  channel_edit: {
    features: ['channel_edit'],
    build(f, _r, p) {
      const base = chan(p)
      const name = f.name == null ? null : text(f.name, 'name', 100)
      const about = f.description == null ? null : text(f.description, 'description', 2048, true)
      const remove = f.remove_photo === true
      const file = picture(p.file, ['image'], 'file: a photo for the channel')
      if (name == null && about == null && !file && !remove) throw new ActionError('give name, description, file (a photo) or remove_photo: true')
      const words = [name != null ? `rename it to "${plainName(name, 100)}"` : '', about != null ? 'a new description' : '', file ? `a new photo (the ${fileLine(file)})` : '', remove ? 'remove its photo' : ''].filter(Boolean)
      return { ...base, data: { name, about, file, remove }, line: `In your channel ${plainName(base.name)}: ${words.join('; ')}${about ? `\n${quoteLines(about)}` : ''}` }
    },
    async run(item, d) {
      const x = item.data as any
      if (x.name != null) await need(d, 'newsletterUpdateName')(item.jid, x.name)
      if (x.about != null) await need(d, 'newsletterUpdateDescription')(item.jid, x.about)
      if (x.file) await need(d, 'newsletterUpdatePicture')(item.jid, await d.readFile(x.file))
      if (x.remove) await need(d, 'newsletterRemovePicture')(item.jid)
      return {}
    },
  },
  channel_post: {
    features: ['channel_post'],
    build(f, _r, p) {
      const base = chan(p)
      const file = picture(p.file, ['image', 'video'], 'a channel post can be words, a photo or a video')
      const words = text(f.text, 'text', 2000, !!file)
      return { ...base, data: { text: words, file }, line: `📣 Post in your channel ${plainName(base.name)}:${file ? ` the ${fileLine(file)}${words ? ', with the words' : ''}` : ''}${words ? `\n${quoteLines(words)}` : ''}` }
    },
    async run(item, d) {
      const x = item.data as any
      const f = x.file as FileInfo | undefined
      const content = f ? { [kindOf(f) === 'image' ? 'image' : 'video']: await d.readFile(f), ...(x.text ? { caption: x.text } : {}) } : { text: x.text }
      return { id: await d.send(item.jid, content) }
    },
  },
  channel_admin: {
    features: ['channel_owner'],
    build(f, _r, p) {
      const base = chan(p)
      if (!p.people?.length) throw new ActionError('person: the exact chat name of the admin')
      const act = pick(f.change, 'change', ['make_owner', 'demote'] as const)
      const x = p.people[0]!
      return { ...base, data: { act, user: x.jid }, line: act === 'make_owner' ? `Hand your channel ${plainName(base.name)} to ${plainName(x.name)} (they become its owner)` : `Remove ${plainName(x.name)} as an admin of your channel ${plainName(base.name)}` }
    },
    async run(item, d) { await need(d, item.data.act === 'make_owner' ? 'newsletterChangeOwner' : 'newsletterDemote')(item.jid, String(item.data.user)); return {} },
  },
  channel_delete: {
    features: ['channel_delete'],
    build(_f, _r, p) { const base = chan(p); return { ...base, data: {}, line: `🗑 Delete your channel ${plainName(base.name)} (it can't be undone)` } },
    async run(item, d) { await need(d, 'newsletterDelete')(item.jid); return {} },
  },
  // ---- calls ----
  call_link: {
    features: ['call_link'],
    build(f, _r, _p, now) {
      const type = pick(f.type, 'type', ['audio', 'video'] as const, 'video')
      const at = when(f.start, 'start', true)
      return { ...mine('call_link', String(now)), data: { type, at }, line: `📞 Make a WhatsApp ${type} call link${at ? ` for ${sayAt(at)}` : ''} (nobody is called; you get the link)` }
    },
    async run(item, d) {
      const at = item.data.at ? { startTime: Math.floor(Number(item.data.at) / 1000) } : undefined
      const token = await need(d, 'createCallLink')(String(item.data.type), at)
      if (!token) throw new Error('WhatsApp did not give a link back')
      return { told: `Call link: https://call.whatsapp.com/${item.data.type === 'audio' ? 'voice' : 'video'}/${token}` }
    },
  },
}

/**
 * With his rule "Ask before sending messages" off, which actions may go at once on his own fresh ask (the bridge's
 * hisOwnAsk; anything not listed is always shown for his yes):
 *  - 'chat': it touches one chat of his and nobody else, and his words named that chat (a name WhatsApp or a link's maker
 *    chose, a community, a channel, a status audience or someone else's contact card are never "named" this way);
 *  - 'self': it changes only his own account, and his words asked for that very thing (SELF_WORDS).
 * Fresh review, 16 Dec 2026: "thanks for your help earlier" must not post a status, nor "what's this link?" join a group.
 */
export const AT_ONCE: Record<string, 'chat' | 'self'> = {
  location: 'chat', poll: 'chat', event: 'chat', share_number: 'chat', request_number: 'chat', edit: 'chat', delete: 'chat', delete_for_me: 'chat',
  unreact: 'chat', pin_message: 'chat', unpin_message: 'chat', star: 'chat', unstar: 'chat', mark_unread: 'chat', clear_chat: 'chat', delete_chat: 'chat',
  disappearing: 'chat', limit_sharing: 'chat', save_contact: 'chat', remove_contact: 'chat', block: 'chat', unblock: 'chat', status_reply: 'chat',
  revoke_invite: 'chat', group_settings: 'chat', join_requests: 'chat', group_photo: 'chat', member_tag: 'chat',
  profile_name: 'self', profile_about: 'self', profile_photo: 'self', remove_profile_photo: 'self', privacy: 'self', default_disappearing: 'self', call_link: 'self',
}
/** His words that ask for a change to his own account, per action. */
export const SELF_WORDS: Record<string, RegExp> = {
  profile_name: /\bname\b/i,
  profile_about: /\babout\b|\bbio\b/i,
  profile_photo: /\b(photo|picture|pic|dp)\b/i,
  remove_profile_photo: /\b(photo|picture|pic|dp)\b/i,
  privacy: /\b(privacy|private|last seen|online|read receipts?|blue ticks?|who can|link previews?|unknown (callers|numbers))\b/i,
  default_disappearing: /\bdisappear/i,
  call_link: /\bcall\b/i,
}
/** May this action go at once on his own fresh ask (`said`: his own words of the last minutes)? */
export function atOnce(i: ActionItem, said: string[], named: (name: string, context: string[]) => boolean): boolean {
  const how = Object.hasOwn(AT_ONCE, i.action) ? AT_ONCE[i.action] : undefined
  if (how === 'self') return !!i.self && (SELF_WORDS[i.action]?.test(said.join('\n')) ?? false)
  if (how === 'chat') return /^c\d+$/.test(i.chatRef) && named(i.name, said) && (i.reach ?? []).every(r => r.chatRef === i.chatRef)
  return false
}

/** Fields of a send check item that are Alfred's other kinds: an action goes in an item of its own. */
const OTHER_KINDS = ['messages', 'files', 'forward', 'react', 'read', 'admins', 'members', 'rename', 'leave', 'reply_to', 'mentions', 'mention_all'] as const

/** Builds one action item of a send check (the session's fields, the bridge's lookups). */
export function buildAction(req: Record<string, any>, r: ActionResolver, prepared: Prepared, now: number): ActionItem {
  const name = String(req.action ?? '').trim()
  const def = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined
  if (!def) throw new ActionError(`"${name}" is not an action I know: ${ACTION_NAMES.join(', ')}`)
  // (an action's own fields may share a name with these: `group` names the group of an invite card, `members` a new
  // community group's people, `description` a community's, `file` a photo)
  const other = OTHER_KINDS.filter(k => req[k] != null && !(k === 'members' && name === 'community_create_group'))
  if (other.length) throw new ActionError(`an action goes in an item of its own (this one also has ${other.join(', ')})`)
  const b = def.build(req, r, prepared, now)
  return {
    kind: 'action', action: name, to: b.to, chatRef: b.chatRef, jid: b.jid, name: b.name, isGroup: b.isGroup, data: b.data, line: b.line,
    ...(b.reach?.length ? { reach: b.reach } : {}), ...(b.self ? { self: true as const } : {}),
  }
}

export async function runAction(item: ActionItem, d: ActionDeps): Promise<Ran> {
  const def = Object.hasOwn(ACTIONS, item.action) ? ACTIONS[item.action] : undefined
  if (!def) throw new Error(`unknown action ${item.action}`)
  return def.run(item, d)
}

/** The file in an action (a profile, group or channel photo, a status, a channel post): shown in his chat before his yes. */
export const actionFile = (i: DraftItem): FileInfo | null => (i.kind === 'action' && i.data.file ? (i.data.file as FileInfo) : null)

/** WhatsApp invite links: chat.whatsapp.com/<code> (groups and communities). */
export function inviteCode(v: unknown, what = 'link'): string {
  const s = String(v ?? '').trim()
  const m = s.match(/^(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{10,40})\/?$/) ?? s.match(/^([A-Za-z0-9]{20,40})$/)
  if (!m) throw new ActionError(`${what} must be a WhatsApp invite link (https://chat.whatsapp.com/...)`)
  return m[1]!
}
/** A channel link: whatsapp.com/channel/<code>. */
export function channelCode(v: unknown): string {
  const s = String(v ?? '').trim()
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9]{10,40})\/?$/)
  if (!m) throw new ActionError('channel must be a channel link (https://whatsapp.com/channel/...) or a channel ref from whatsapp_read')
  return m[1]!
}

/** The routes the feature list may point at for actions (test/wa-features.test.ts). */
export const ACTION_NAMES = Object.keys(ACTIONS)
