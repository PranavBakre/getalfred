// POST /api/alive: one weekly count from an Alfred install (lib.mjs handleAlive says what is accepted and kept).
// Stored as a small private file in this project's Vercel Blob store, deleted by Blob itself after two weeks.
import { list, put } from '@vercel/blob'
import { ALIVE_DEFAULT_CAP, ALIVE_TTL_DAYS, Limits, handleAlive } from '../lib.mjs'

const limits = new Limits({ perInstall: 3, perAddress: 50, perDay: 300 }) // per code and per address a day, in this instance
const memo = { capped: new Set() }
// at most 1,000: the week's files are counted in one list page (and past ~140 the free plan's operations run out)
const cap = Number(process.env.ALIVE_WEEKLY_CAP) > 0 ? Math.min(1000, Math.floor(Number(process.env.ALIVE_WEEKLY_CAP))) : ALIVE_DEFAULT_CAP
const create = async (pathname, body) => {
  try {
    await put(pathname, body, { access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: false, ttlDays: ALIVE_TTL_DAYS })
  } catch (e) {
    if (e?.name === 'BlobPreconditionFailedError' || /already exists/i.test(String(e?.message))) throw Object.assign(new Error('exists'), { exists: true })
    throw e
  }
}
const store = {
  week: async (prefix, limit) => {
    const r = await list({ prefix, limit })
    return { count: r.blobs.length + (r.hasMore ? 1 : 0), paths: r.blobs.map(b => b.pathname) }
  },
  create,
  markCapped: pathname => create(pathname, JSON.stringify({ capped: true })),
}

export async function POST(request) {
  return handleAlive(request, { limits, store, cap, memo, off: process.env.ALIVE_OFF === '1' })
}

export async function GET() {
  return Response.json({ error: 'POST only' }, { status: 405 })
}
