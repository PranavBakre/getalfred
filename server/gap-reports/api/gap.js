// POST /api/gap: one gap report from an Alfred install (lib.mjs says what is accepted). Stored as a small private file
// in this project's Vercel Blob store; nothing else is kept.
import { put } from '@vercel/blob'
import { Limits, handle } from '../lib.mjs'

const limits = new Limits()
const store = {
  // never overwrites: a slot already taken today throws { exists: true } (lib.mjs counts the day's cap this way)
  save: async (pathname, body) => {
    try {
      await put(pathname, body, { access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: false })
    } catch (e) {
      if (e?.name === 'BlobPreconditionFailedError' || /already exists/i.test(String(e?.message))) throw Object.assign(new Error('exists'), { exists: true })
      throw e
    }
  },
}

export async function POST(request) {
  return handle(request, { limits, store })
}

export async function GET() {
  return Response.json({ error: 'POST only' }, { status: 405 })
}
