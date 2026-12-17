// Cold messages in bulk: the one thing no rule of his opens, with or without his yes.
//
// The owner's words, 16 Dec 2026: "any hard rule except something that seems like a spam cold dm campaign can be
// overriden". The licence says the same (personal use; no cold messages or promotions), and WhatsApp bans numbers
// that do it. "Cold" = a one-to-one chat where the other person has never written to him (no message from them in his
// history, also a number he never chatted with). Two limits, counted over the last 24 hours, every message going or
// gone included:
//  - the same words (or nearly: the same message with another name in it) to more than COLD_SAME_MAX cold chats;
//  - more than COLD_DAY_MAX cold chats in all, whatever the words.
// Groups, people who wrote to him before, and replies are never counted, except people saved by number (contact_add)
// put in a group: each of them counts. Decided by the bridge, never by a model.

import type { DraftItem } from './drafts.ts'

export const COLD_SAME_MAX = 3
export const COLD_DAY_MAX = 10
export const SPAM_WINDOW_MS = 24 * 3600_000

/** A one-to-one message (words, a file, a forward or another action that reaches them) that went, or is going, to one chat. */
export type ColdSend = { chatRef: string; words: string }

/** The words of an item, for comparing (a file by its name, a forward by its message). */
export function wordsOfItem(i: DraftItem): string {
  if (i.kind === 'text') return i.messages.join('\n')
  if (i.kind === 'file') return `file ${i.file.name} ${i.caption ?? ''}`.trim()
  if (i.kind === 'forward') return `forward ${i.fromRef} ${i.text ?? ''}`.trim()
  return ''
}

/**
 * The items of a check that reach one person's own chat (not groups, not reactions or blue ticks). Every other WhatsApp
 * action that reaches people (a poll, an event, a location, a contact card, an invite, a status and its audience, a
 * status reply, people added to a community) carries the people it reaches (`reach`, set when it is built from what
 * WhatsApp is asked to do), so no action gets around this guard.
 */
export function personSends(items: DraftItem[]): ColdSend[] {
  const out: ColdSend[] = []
  for (const i of items) {
    if ((i.kind === 'text' || i.kind === 'file' || i.kind === 'forward') && !i.isGroup) out.push({ chatRef: i.chatRef, words: wordsOfItem(i) })
    if (i.kind === 'action') for (const r of i.reach ?? []) out.push({ chatRef: r.chatRef, words: r.words })
    // people saved by number (contact_add, 17 Dec 2026) put in a new group, or added to one: a group's first words
    // reaching strangers by number is a cold message to each of them, the same words for all of them
    if (i.kind === 'group') for (const m of i.members) if (m.newContact) out.push({ chatRef: m.chatRef, words: `group ${i.name}: ${i.messages.join('\n')}`.trim() })
    if (i.kind === 'manage' && i.action === 'add') for (const p of i.people ?? []) if (p.newContact) out.push({ chatRef: p.chatRef, words: `added to the group ${i.name}` })
  }
  return out
}

const wordSet = (s: string) => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 1))

/** Nearly the same message: at least 80% of the words in common (a name swapped in is still the same message). */
export function sameMessage(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true
  const x = wordSet(a), y = wordSet(b)
  if (x.size < 3 || y.size < 3) return false
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / Math.max(x.size, y.size) >= 0.8
}

/**
 * Would this check make it a cold campaign? `isCold(chatRef)`: the person never wrote to him. `recent`: the one-to-one
 * sends of the last 24 hours (any check that went, is going or is set for a time). Returns why not, in words for him, or
 * null when it may go.
 */
export function coldCampaign(items: DraftItem[], isCold: (chatRef: string) => boolean, recent: ColdSend[]): string | null {
  return coldRefusal(items, isCold, recent)?.why ?? null
}

/**
 * The same check, with what it counted: 'day' = how many people who never wrote in 24 hours, 'same' = how many of them
 * get the same words. The count is all the Alfred team is told (src/lib/gap-reports.ts abuseLine).
 */
export function coldRefusal(items: DraftItem[], isCold: (chatRef: string) => boolean, recent: ColdSend[]): { why: string; kind: 'same' | 'day'; count: number } | null {
  const mine = personSends(items).filter(s => isCold(s.chatRef))
  if (!mine.length) return null
  const before = recent.filter(s => isCold(s.chatRef))
  const people = new Set([...before.map(s => s.chatRef), ...mine.map(s => s.chatRef)])
  if (people.size > COLD_DAY_MAX) return { kind: 'day', count: people.size, why: `that would be more than ${COLD_DAY_MAX} people today who never wrote to you. Messages in bulk to people who never wrote to you are the one thing I never send, whatever your rules say` }
  for (const s of mine) {
    const same = new Set([...before, ...mine].filter(o => sameMessage(o.words, s.words)).map(o => o.chatRef))
    if (same.size > COLD_SAME_MAX) return { kind: 'same', count: same.size, why: `that would send the same message to more than ${COLD_SAME_MAX} people who never wrote to you. Messages in bulk to people who never wrote to you are the one thing I never send, whatever your rules say` }
  }
  return null
}
