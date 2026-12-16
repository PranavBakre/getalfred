// Files that go to other people in a send check: what each one is, what may never go, and the exact bytes.
//
// Ported from the owner's own assistant (16 Dec 2026, after it found a person's ID card and told him to forward it
// himself: "you should have the ability to do everything that I can do on WhatsApp"). Alfred has sent one file per
// item since 0.2.0, named and sized in the check; this adds what that port learned:
//  - logins, keys, hidden folders, the Library folder and the bridge's own folder can never be attached, whatever the
//    session asks (a prompt-injected session must not be able to put a key in front of a tired yes);
//  - the bridge's copy is hashed when the check is made: on his yes those exact bytes go, and a copy that changed is
//    refused, never sent;
//  - photos, videos, GIFs, round video notes, audio, voice notes (.ogg/.opus), stickers (.webp) and any document each go
//    as WhatsApp's own kind of message, and a photo, video or voice note can go as view once.

import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { basename, extname, join, sep } from 'node:path'
import type { FileInfo } from './store.ts'

export type FileKind = 'image' | 'video' | 'gif' | 'video_note' | 'audio' | 'voice' | 'document' | 'sticker'
export class FileError extends Error {}

/** this bridge reads a file into memory to send it */
export const MAX_FILE_BYTES = 64 * 1024 * 1024
/** files and forwards for one person in one check (a `files` list beyond this is refused) */
export const MAX_FILES = 10

/** What a file is called in what he reads. */
export const KIND_WORD: Record<FileKind, string> = {
  image: 'photo', video: 'video', gif: 'GIF', video_note: 'video note', audio: 'audio', voice: 'voice note', document: 'file', sticker: 'sticker',
}

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.heic': 'image/heic',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg; codecs=opus', '.opus': 'audio/ogg; codecs=opus', '.wav': 'audio/wav',
  '.pdf': 'application/pdf', '.csv': 'text/csv', '.txt': 'text/plain', '.md': 'text/markdown', '.html': 'text/html', '.json': 'application/json',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip', '.vcf': 'text/vcard', '.ics': 'text/calendar',
}
export const mimeOf = (ext: string) => MIME[ext.toLowerCase()] ?? 'application/octet-stream'

const isPicture = (b: Buffer, ext: string) => (ext === '.png' ? b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  : ext === '.webp' ? b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'
  : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)

/**
 * How a file goes, from the file itself and the session's `as`: a picture that really is one goes as a photo, an .mp4 as
 * a video; anything unclear goes as a document. `as`: document | sticker | voice | gif | video_note.
 */
export function kindFor(ext: string, head: Buffer, as?: unknown): FileKind {
  const e = ext.toLowerCase()
  const a = as == null || as === '' ? '' : String(as).trim().toLowerCase()
  if (a === 'document' || a === 'file') return 'document'
  if (a === 'sticker') {
    if (e !== '.webp' || !isPicture(head, '.webp')) throw new FileError('a sticker must be a .webp picture')
    return 'sticker'
  }
  if (a === 'gif' || a === 'video_note') {
    if (e !== '.mp4' && e !== '.m4v') throw new FileError(`a ${a === 'gif' ? 'GIF' : 'video note'} must be an .mp4 video (WhatsApp plays GIFs as short videos)`)
    return a
  }
  if (a === 'voice') {
    if (e !== '.ogg' && e !== '.opus') throw new FileError('a voice note must be an .ogg or .opus file (WhatsApp plays only those as voice notes)')
    return 'voice'
  }
  if (a && !['photo', 'image', 'video', 'audio'].includes(a)) throw new FileError(`"as" can be document, sticker, voice, gif or video_note (or left out), not "${a}"`)
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(e) && isPicture(head, e)) return 'image'
  if (e === '.mp4' || e === '.m4v' || e === '.mov') return 'video'
  if (['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav'].includes(e)) return 'audio'
  return 'document'
}

/** The kind of a file approved before kinds were kept (Alfred 0.2.0 to 0.10.0): by its name, as it was sent then. */
export function kindOf(f: FileInfo): FileKind {
  if (f.kind) return f.kind as FileKind
  const e = extname(f.name).toLowerCase()
  return ['.jpg', '.jpeg', '.png', '.webp'].includes(e) ? 'image' : ['.mp4', '.mov', '.m4v'].includes(e) ? 'video' : 'document'
}

/** a size the way he reads it */
export function sizeWords(n: number): string {
  const kb = n / 1024
  return kb < 1 ? '1 KB' : kb < 1024 ? `${Math.round(kb)} KB` : `${(kb / 1024).toFixed(1)} MB`
}

// ---- the guard ----------------------------------------------------------------------------------------------------

export type GuardCtx = {
  home: string
  /** the bridge's state folder (WhatsApp login, tokens, database), as given and with links followed */
  stateDirs: string[]
  /** folders inside the state folder whose files may go (the media folder; the history copy only for a forward) */
  allow: string[]
  /**
   * Alfred's own folders that sit inside a hidden one by design (the session's folder, ~/.alfred/home): a file the
   * session saved there may go; hidden folders below it (its .claude settings) never.
   */
  roots?: string[]
}

/** names that are logins, keys, password stores or databases: never attached, whatever folder they are in */
const KEYISH = /^(id_[a-z0-9_-]+(\.pub)?|.*secret.*|.*credential.*|.*passw(or)?d.*|.*token.*|.*api[-_]?key.*|.*service[-_]?account.*\.json|.*adminsdk.*\.json|.*bitwarden.*|auth(\.[\w-]+)?\.json|.*cookies?(\.[\w-]+)?|.*\.env(\.[\w-]+)?|env(\.[\w-]+)?|terminal-key|known_hosts|authorized_keys|.*\.(pem|p12|pfx|ppk|keychain|keychain-db|kdbx|1pux|1pif|ovpn|mobileprovision|gpg|asc|der|crt|cer|jks|keystore|key|sqlite3?|db)(-(wal|shm|journal))?)$/i

/**
 * Why this path may never be attached, or null. The bridge checks the path as asked AND with links followed, so a
 * harmless-looking link to a key is refused too. iCloud Drive and the cloud folders (Google Drive, Dropbox) live under
 * Library but are his documents: those may go.
 */
export function refusedPath(path: string, ctx: GuardCtx): string | null {
  // macOS shows the same folders under /System/Volumes/Data too: check the plain path as well
  const plainPath = path.replace(/^\/System\/Volumes\/Data(?=\/)/i, '')
  for (const abs of plainPath === path ? [path] : [path, plainPath]) {
    const why = refusedOne(abs, ctx)
    if (why) return why
  }
  return null
}
function refusedOne(abs: string, ctx: GuardCtx): string | null {
  const low = abs.toLowerCase()
  const within = (dir: string) => { const d = dir.toLowerCase(); return low === d || low.startsWith(d.endsWith(sep) ? d : d + sep) }
  const allowed = ctx.allow.find(within)
  if (!allowed && ctx.stateDirs.some(within)) return "that is in Alfred's own folder (its WhatsApp login, keys and database): nothing from it can be sent"
  // hidden folders count from Alfred's own folder down (it lives in ~/.alfred by design), anywhere else from the top
  const root = allowed ?? (ctx.roots ?? []).find(within)
  const rel = root ? abs.slice(root.length) : abs
  if (rel.split(sep).some(p => p.startsWith('.') && p !== '.' && p !== '..')) return 'it is in a hidden folder or is a hidden file (where logins and keys live, like .ssh, .config or .env): nothing from those can be sent'
  if (KEYISH.test(basename(abs))) return 'it looks like a key, a password store, a login file or a database: those can never be sent'
  const lib = join(ctx.home, 'Library')
  // iCloud Drive itself (not other apps' iCloud folders) and the cloud drives (Google Drive, Dropbox...) are his documents
  if (within(lib) && !within(join(lib, 'Mobile Documents', 'com~apple~CloudDocs')) && !within(join(lib, 'CloudStorage'))) return "it is in the Library folder (apps' private data, keychains, mail, messages): nothing from it can be sent"
  return null
}

export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/**
 * Reads a whole regular file without following a last link and without hanging on a pipe. `same`: the file must still
 * be the one at that path once open (a folder swapped for a link between the check and the open is caught).
 */
export async function readWhole(abs: string, max = MAX_FILE_BYTES, same = false): Promise<Buffer> {
  const fh = await open(abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
  try {
    const st = await fh.stat()
    if (same) {
      let now: Awaited<ReturnType<typeof stat>> | null = null
      try { now = await stat(await realpath(abs)) } catch { /* gone */ }
      if (!now || now.dev !== st.dev || now.ino !== st.ino || (await realpath(abs).catch(() => '')) !== abs) throw new FileError(`${basename(abs)} changed while it was being read; nothing was put up`)
    }
    if (!st.isFile()) throw new FileError(`not a file: ${basename(abs)}`)
    // a second name for the same data could be a login or a token under another name
    if (st.nlink !== 1) throw new FileError(`refusing ${basename(abs)}: it has another name somewhere (a hard link); save a fresh copy and send that`)
    if (st.size > max) throw new FileError(`${basename(abs)} is ${sizeWords(st.size)}, over the ${sizeWords(max)} that can go from here`)
    if (st.size === 0) throw new FileError(`${basename(abs)} is empty`)
    const buf = Buffer.alloc(st.size + 1)
    let got = 0
    for (let r; got < buf.length && (r = await fh.read(buf, got, buf.length - got, got)).bytesRead > 0;) got += r.bytesRead
    if (got > max) throw new FileError(`${basename(abs)} is over the ${sizeWords(max)} that can go from here`)
    return buf.subarray(0, got)
  } finally { await fh.close() }
}

/** the copy he was shown, read again right before it goes: the same size, and the same bytes when the hash was kept */
export function sameAsShown(f: FileInfo, buf: Buffer): boolean {
  return buf.length === f.size && (!f.sha256 || sha256(buf) === f.sha256)
}

/**
 * Baileys' message content for a file, exactly as approved. `forwarded`: WhatsApp's Forwarded label. A caption goes only
 * where WhatsApp shows one (photo, video, GIF, document).
 */
export function fileContent(f: FileInfo, buf: Buffer, caption?: string, forwarded = false): Record<string, unknown> {
  const kind = kindOf(f)
  const ext = extname(f.name).toLowerCase()
  const cap = caption ? { caption } : {}
  const fwd = forwarded ? { contextInfo: { isForwarded: true, forwardingScore: 1 } } : {}
  const once = f.viewOnce ? { viewOnce: true } : {}
  const mimetype = f.mimetype ?? mimeOf(ext)
  switch (kind) {
    case 'image': return { image: buf, ...cap, ...fwd, ...once }
    case 'video': return { video: buf, ...cap, ...fwd, ...once }
    case 'gif': return { video: buf, mimetype: 'video/mp4', gifPlayback: true, ...cap, ...fwd }
    case 'video_note': return { video: buf, mimetype: 'video/mp4', ptv: true, ...fwd }
    case 'audio': return { audio: buf, mimetype, ...fwd }
    case 'voice': return { audio: buf, mimetype: 'audio/ogg; codecs=opus', ptt: true, ...fwd, ...once }
    case 'sticker': return { sticker: buf, ...fwd }
    default: return { document: buf, fileName: f.name, mimetype, ...cap, ...fwd }
  }
}

/** A caption on a kind WhatsApp shows none on, or view once on a kind that has none: refused with the reason. */
export function fileProblem(kind: FileKind, caption: string | undefined, viewOnce: boolean): string | null {
  if (viewOnce && !['image', 'video', 'voice'].includes(kind)) return 'view once works for a photo, a video or a voice note'
  if (caption && ['audio', 'voice', 'sticker', 'video_note'].includes(kind)) return `a ${KIND_WORD[kind]} cannot carry a caption on WhatsApp: put the words in a message instead`
  return null
}
