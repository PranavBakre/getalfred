// Messages the person sends to an AI on WhatsApp (Meta AI, or another AI agent on WhatsApp's bot platform, whose
// address ends in "@bot") are not for Alfred.
//
// Why this file exists (16 Dec 2026): a friend asked Muse, an AI agent on WhatsApp, for iPhone prices, and Alfred
// answered the same question in his "Message yourself" chat. WhatsApp's own library (Baileys 7, decodeMessageNode)
// files a message sent from the phone under its `recipient`, EXCEPT when that recipient is an AI bot: then it files
// it under the sender, which is the person himself. So a message to Muse reaches Alfred looking exactly like one he
// typed in "Message yourself" (same chat, fromMe), and the bot's address is gone from the message by then.
// The raw message from WhatsApp still carries it (`recipient="...@bot"`), and it arrives before the library hands the
// decoded message on, so the bridge notes those message ids here and leaves them alone.

export const BOT_DOMAIN = '@bot'
// as long as the bridge's stale window: Baileys may hand over a message its phone re-sent up to an hour later
// (placeholder resend, Socket/chats.js) without a fresh raw message, and anything older is dropped as stale anyway
const KEEP_MS = 6 * 3600_000
const MAX_IDS = 5000

/** True for an AI bot's address on WhatsApp (Meta AI and the agents on its bot platform). */
export function isAiBotJid(jid: unknown): boolean {
  return typeof jid === 'string' && jid.endsWith(BOT_DOMAIN)
}

/** Ids of messages the person sent to an AI bot, kept six hours (the bridge's stale window). */
export class BotSends {
  private ids = new Map<string, number>()
  private now: () => number
  constructor(now: () => number = Date.now) { this.now = now }

  note(id: string): void {
    this.ids.set(id, this.now())
    if (this.ids.size > MAX_IDS) this.prune(true)
  }

  has(id: string): boolean {
    const at = this.ids.get(id)
    if (at === undefined) return false
    if (this.now() - at > KEEP_MS) { this.ids.delete(id); return false }
    return true
  }

  private prune(hard: boolean): void {
    const cut = this.now() - KEEP_MS
    for (const [id, at] of this.ids) if (at < cut) this.ids.delete(id)
    // still too many (a flood within half an hour): drop the oldest
    if (hard && this.ids.size > MAX_IDS) {
      const extra = this.ids.size - MAX_IDS
      let i = 0
      for (const id of this.ids.keys()) { if (i++ >= extra) break; this.ids.delete(id) }
    }
  }
}

type RawSocket = { on(event: string, fn: (node: any) => void): void }

/**
 * Watch the raw messages WhatsApp sends this Mac and note every one addressed to an AI bot. Baileys emits 'CB:message'
 * for each message stanza and its own handler (registered first) decrypts asynchronously, so this note is in place
 * before the decoded message reaches `messages.upsert`.
 */
export function watchBotSends(ws: RawSocket | undefined, sends: BotSends): boolean {
  if (!ws || typeof ws.on !== 'function') return false
  ws.on('CB:message', (node: any) => {
    const a = node?.attrs
    if (a && typeof a.id === 'string' && isAiBotJid(a.recipient)) sends.note(a.id)
  })
  return true
}
