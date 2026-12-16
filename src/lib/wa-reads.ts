// Looking things up on WhatsApp (whatsapp_read): nothing changes, nothing is sent, no yes needed.
//
// Ported from the owner's own assistant (16 Dec 2026). Every answer names people the way he knows them (his chat
// names, or the name they set with a "~"), never by number; anything the session may act on next (a join request, a
// channel, a post, a status) comes with a short ref the bridge keeps ("jr3", "ch2", "cp9", "s4").

import type { DatabaseSync } from 'node:sqlite'
import { ActionError, channelCode, inviteCode } from './wa-actions.ts'

type RefKind = 'jr' | 'cr' | 'ch' | 'cp'
const REF_WORDS: Record<RefKind, string> = { jr: 'join request', cr: 'community join request', ch: 'channel', cp: 'channel post' }

/** Short refs for things outside his chat history, kept a week; statuses seen live, kept two days. */
export class Refs {
  private db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`CREATE TABLE IF NOT EXISTS wa_refs (n INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS statuses (n INTEGER PRIMARY KEY AUTOINCREMENT, wa_id TEXT NOT NULL, poster TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
        text TEXT NOT NULL, at INTEGER NOT NULL, mine INTEGER NOT NULL DEFAULT 0, audience TEXT, UNIQUE(wa_id, poster))`)
  }
  put(kind: RefKind, v: unknown, now = Date.now()): string {
    const r = this.db.prepare('INSERT INTO wa_refs(kind,json,at) VALUES(?,?,?)').run(kind, JSON.stringify(v), now)
    this.db.prepare('DELETE FROM wa_refs WHERE at < ?').run(now - 7 * 86_400_000)
    return `${kind}${r.lastInsertRowid}`
  }
  get<T>(ref: string, kind: RefKind): T {
    const m = String(ref ?? '').trim().match(/^([a-z]+)(\d+)$/)
    const row = m && m[1] === kind ? this.db.prepare('SELECT json FROM wa_refs WHERE n=? AND kind=?').get(Number(m[2]), kind) as any : null
    if (!row) throw new ActionError(`"${ref}" is not a ${REF_WORDS[kind]} ref from whatsapp_read (they last a week)`)
    return JSON.parse(row.json) as T
  }
  /** a status someone posted (or he posted from here or from his phone) */
  saveStatus(s: { waId: string; poster: string; name: string; kind: string; text: string; at: number; mine?: boolean; audience?: string[] }): void {
    // the echo of a status posted here can arrive before the send returns: its audience is filled in whichever comes second
    this.db.prepare(`INSERT INTO statuses(wa_id,poster,name,kind,text,at,mine,audience) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(wa_id, poster) DO UPDATE SET audience = COALESCE(statuses.audience, excluded.audience), mine = MAX(statuses.mine, excluded.mine)`)
      .run(s.waId, s.poster, s.name, s.kind, s.text.slice(0, 1000), s.at, s.mine ? 1 : 0, s.audience ? JSON.stringify(s.audience) : null)
    this.db.prepare('DELETE FROM statuses WHERE at < ?').run(s.at - 2 * 86_400_000)
  }
  status(ref: string): { ref: string; waId: string; poster: string; name: string; text: string; kind: string; mine: boolean; audience?: string[] } {
    const m = String(ref ?? '').trim().match(/^s(\d+)$/)
    const r = m ? this.db.prepare('SELECT * FROM statuses WHERE n=?').get(Number(m[1])) as any : null
    if (!r) throw new ActionError(`"${ref}" is not a status ref from whatsapp_read statuses (statuses are kept two days)`)
    return { ref: `s${r.n}`, waId: r.wa_id, poster: r.poster, name: r.name, text: r.text, kind: r.kind, mine: !!r.mine, ...(r.audience ? { audience: JSON.parse(r.audience) } : {}) }
  }
  statuses(now = Date.now()): { ref: string; from: string; poster: string; kind: string; text: string; at: string; mine: boolean }[] {
    return (this.db.prepare('SELECT * FROM statuses WHERE at >= ? ORDER BY at DESC LIMIT 200').all(now - 86_400_000) as any[])
      .map(r => ({ ref: `s${r.n}`, from: r.mine ? 'you' : r.name, poster: r.poster, kind: r.kind, text: r.text, at: new Date(r.at).toISOString(), mine: !!r.mine }))
  }
}

export type ReadDeps = {
  sock: any
  refs: Refs
  /** a person or group as he knows them (never a number) */
  nameOf(jid: string): string
  /** a chat of his by exact name or ref: its WhatsApp id */
  chatJid(nameOrRef: string, kind?: 'person' | 'group'): { jid: string; name: string }
  /** his communities by exact name */
  community(name: string): Promise<{ jid: string; name: string }>
  now(): number
}

const need = (d: ReadDeps, fn: string) => {
  if (typeof d.sock?.[fn] !== 'function') throw new Error(`this WhatsApp connection can't do that (${fn} is missing)`)
  return d.sock[fn].bind(d.sock)
}
const PRIVACY_WORDS: Record<string, string> = { all: 'everyone', contacts: 'my contacts', contact_blacklist: 'my contacts except some', none: 'nobody', match_last_seen: 'same as last seen', known: 'known numbers only' }

/** A channel's posts out of WhatsApp's answer (each with its server id, time and words). */
export async function channelPosts(node: any): Promise<{ serverId: string; at: number; text: string }[]> {
  const { proto } = await import('@whiskeysockets/baileys') as any
  const out: { serverId: string; at: number; text: string }[] = []
  const walk = (n: any) => {
    if (!n || typeof n !== 'object') return
    if (n.tag === 'message' && n.attrs?.server_id) {
      let words = ''
      const pt = Array.isArray(n.content) ? n.content.find((c: any) => c?.tag === 'plaintext') : null
      if (pt?.content) {
        try {
          const m = proto.Message.decode(pt.content as Uint8Array)
          words = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || (m.imageMessage ? '[photo]' : m.videoMessage ? '[video]' : m.pollCreationMessage?.name ? `[poll] ${m.pollCreationMessage.name}` : '')
        } catch { /* a post this bridge can't read: kept without words */ }
      }
      out.push({ serverId: String(n.attrs.server_id), at: Number(n.attrs.t ?? 0), text: String(words ?? '').slice(0, 300) })
    }
    if (Array.isArray(n.content)) for (const c of n.content) walk(c)
  }
  walk(node)
  return out
}

/** Each lookup is one entry; wa-features.ts points at them as "read:<name>". */
export const READS: Record<string, (a: Record<string, any>, d: ReadDeps) => Promise<unknown>> = {
  async blocked(_a, d) {
    const list = (await need(d, 'fetchBlocklist')()) as (string | undefined)[]
    return { blocked: (list ?? []).filter(Boolean).map(j => d.nameOf(j!)) }
  },
  async privacy(_a, d) {
    const s = await need(d, 'fetchPrivacySettings')(true) as Record<string, string>
    return Object.fromEntries(Object.entries(s ?? {}).map(([k, v]) => [k, PRIVACY_WORDS[v] ?? v]))
  },
  async about(a, d) {
    const c = d.chatJid(String(a.person ?? ''), 'person')
    const r = await need(d, 'fetchStatus')(c.jid) as any[]
    const st = r?.[0]?.status
    return { person: c.name, about: st?.status ?? null, since: st?.setAt ? new Date(st.setAt).toISOString() : null }
  },
  async profile_photo(a, d) {
    const c = d.chatJid(String(a.chat ?? a.person ?? a.group ?? ''))
    try { return { chat: c.name, url: (await need(d, 'profilePictureUrl')(c.jid, 'image')) ?? null } } catch { return { chat: c.name, url: null, note: 'no photo, or hidden by their privacy settings' } }
  },
  async business_profile(a, d) {
    const c = d.chatJid(String(a.person ?? ''), 'person')
    const p = await need(d, 'getBusinessProfile')(c.jid) as any
    if (!p) return { person: c.name, business: false }
    return { person: c.name, business: true, description: p.description ?? null, category: p.category ?? null, website: p.website ?? null, email: p.email ?? null, address: p.address ?? null, hours: p.business_hours ?? null }
  },
  async catalog(a, d) {
    const c = d.chatJid(String(a.person ?? ''), 'person')
    const cat = await need(d, 'getCatalog')({ jid: c.jid, limit: Math.min(Number(a.limit ?? 20) || 20, 50) }) as any
    let collections: any = null
    try { collections = await need(d, 'getCollections')(c.jid, 10) } catch { /* not every catalog has them */ }
    return { person: c.name, products: (cat?.products ?? []).map((p: any) => ({ name: p.name, price: p.price, currency: p.currency, description: p.description ?? null, url: p.url ?? null })), collections: (collections?.collections ?? []).map((x: any) => ({ name: x.name, products: (x.products ?? []).length })) }
  },
  async disappearing(a, d) {
    const c = d.chatJid(String(a.person ?? ''), 'person')
    const r = await need(d, 'fetchDisappearingDuration')(c.jid) as any[]
    const s = Number(r?.[0]?.disappearing_mode?.duration ?? 0)
    return { person: c.name, timer: s ? (s >= 7_776_000 ? '90 days' : s >= 604_800 ? '7 days' : '24 hours') : 'off' }
  },
  async reachout_limit(_a, d) {
    const lock = await need(d, 'fetchAccountReachoutTimelock')().catch(() => null)
    const cap = await need(d, 'fetchNewChatMessageCap')().catch(() => null)
    return { limited: lock?.isActive ?? null, until: lock?.timeEnforcementEnds ? new Date(Number(lock.timeEnforcementEnds) * 1000).toISOString() : null, newChatsCap: cap ?? null }
  },
  async group_info(a, d) {
    const c = d.chatJid(String(a.group ?? ''), 'group')
    const m = await need(d, 'groupMetadata')(c.jid) as any
    return {
      group: c.name, subject: m.subject, description: m.desc ?? null, members: (m.participants ?? []).length,
      admins: (m.participants ?? []).filter((p: any) => p.admin).map((p: any) => d.nameOf(p.phoneNumber ?? p.id)),
      onlyAdminsSend: !!m.announce, onlyAdminsEditInfo: !!m.restrict, approveNewMembers: !!m.joinApprovalMode, onlyAdminsAdd: m.memberAddMode === false,
      disappearing: m.ephemeralDuration ? `${Math.round(m.ephemeralDuration / 86_400)} days` : 'off',
      community: m.linkedParent ? d.nameOf(m.linkedParent) : null,
    }
  },
  async invite_info(a, d) {
    const m = await need(d, 'groupGetInviteInfo')(inviteCode(a.link)) as any
    return { group: m.subject, description: m.desc ?? null, members: m.size ?? (m.participants ?? []).length, made: m.creation ? new Date(m.creation * 1000).toISOString() : null }
  },
  async join_requests(a, d) {
    const c = d.chatJid(String(a.group ?? ''), 'group')
    const list = await need(d, 'groupRequestParticipantsList')(c.jid) as any[]
    return { group: c.name, requests: (list ?? []).map(x => { const jid = String(x.jid ?? x.phone_number ?? ''); const name = d.nameOf(jid); return { ref: d.refs.put('jr', { group: c.jid, jid, name }, d.now()), who: name, asked: x.request_time ? new Date(Number(x.request_time) * 1000).toISOString() : null } }) }
  },
  async communities(_a, d) {
    const all = await need(d, 'communityFetchAllParticipating')() as Record<string, any>
    return { communities: Object.values(all ?? {}).map((x: any) => ({ name: x.subject, members: (x.participants ?? []).length })) }
  },
  async community(a, d) {
    const c = await d.community(String(a.community ?? ''))
    const m = await need(d, 'communityMetadata')(c.jid) as any
    const linked = await need(d, 'communityFetchLinkedGroups')(c.jid).catch(() => null) as any
    let link: string | null = null
    try { const code = await need(d, 'communityInviteCode')(c.jid); link = code ? `https://chat.whatsapp.com/${code}` : null } catch { /* only admins can get it */ }
    return { community: c.name, description: m.desc ?? null, members: (m.participants ?? []).length, groups: (linked?.linkedGroups ?? []).map((g: any) => ({ name: g.subject, members: g.size ?? null })), inviteLink: link }
  },
  async community_invite_info(a, d) {
    const m = await need(d, 'communityGetInviteInfo')(inviteCode(a.link)) as any
    return { community: m.subject, description: m.desc ?? null, members: m.size ?? (m.participants ?? []).length }
  },
  async community_requests(a, d) {
    const c = await d.community(String(a.community ?? ''))
    const list = await need(d, 'communityRequestParticipantsList')(c.jid) as any[]
    return { community: c.name, requests: (list ?? []).map(x => { const jid = String(x.jid ?? ''); const name = d.nameOf(jid); return { ref: d.refs.put('cr', { community: c.jid, jid, name }, d.now()), who: name } }) }
  },
  async channel(a, d) {
    const m = await need(d, 'newsletterMetadata')('invite', channelCode(a.channel)) as any
    if (!m?.id) throw new ActionError('WhatsApp knows no channel by that link')
    const name = m.name ?? m.thread_metadata?.name ?? 'the channel'
    return { ref: d.refs.put('ch', { jid: m.id, name }, d.now()), channel: name, description: m.description ?? m.thread_metadata?.description ?? null, followers: m.subscribers ?? null, verified: m.verification === 'VERIFIED', muted: m.mute_state === 'ON' }
  },
  async channel_posts(a, d) {
    const ch = d.refs.get<{ jid: string; name: string }>(String(a.channel ?? ''), 'ch')
    const node = await need(d, 'newsletterFetchMessages')(ch.jid, Math.min(Number(a.count ?? 10) || 10, 50), undefined, undefined)
    return { channel: ch.name, posts: (await channelPosts(node)).map(p => ({ ref: d.refs.put('cp', { jid: ch.jid, serverId: p.serverId, text: p.text }, d.now()), at: p.at ? new Date(p.at * 1000).toISOString() : null, text: p.text })) }
  },
  async channel_stats(a, d) {
    const ch = d.refs.get<{ jid: string; name: string }>(String(a.channel ?? ''), 'ch')
    const subs = await need(d, 'newsletterSubscribers')(ch.jid).catch(() => null) as any
    const admins = await need(d, 'newsletterAdminCount')(ch.jid).catch(() => null)
    return { channel: ch.name, followers: subs?.subscribers ?? null, admins }
  },
  async statuses(_a, d) {
    // named the way he knows them now (his chats may not have been readable the moment a status came in)
    const named = (x: { from: string; poster: string; mine: boolean }) => { if (x.mine) return 'you'; const n = d.nameOf(x.poster); return n.startsWith('someone ') ? x.from : n }
    return { statuses: d.refs.statuses(d.now()).map(({ poster, ...x }) => ({ ...x, from: named({ ...x, poster }) })), note: 'statuses seen since Alfred last started, kept for a day; reply with the status_reply action' }
  },
}

export const READ_NAMES = Object.keys(READS)
