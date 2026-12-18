// POST /api/problem: an update failed on some Mac, or something else broke there (lib.mjs handleProblem says what is accepted and kept). Stored as a
// small private file in this project's Vercel Blob store, deleted by Blob itself after PROBLEM_TTL_DAYS.
import { list, put } from '@vercel/blob'
import { Limits, PROBLEM_DAILY_CAP, PROBLEM_TTL_DAYS, handleProblem } from '../lib.mjs'

// per release-and-error and per address a day, in this instance: the same failure from many Macs is still counted
const limits = new Limits({ perInstall: 20, perAddress: 4, perDay: 50 })
const memo = { capped: new Set() }
const cap = Number(process.env.PROBLEM_DAILY_CAP) > 0 ? Math.min(1000, Math.floor(Number(process.env.PROBLEM_DAILY_CAP))) : PROBLEM_DAILY_CAP // raise only on a paid Blob plan
const store = {
  day: async (prefix, limit) => {
    const r = await list({ prefix, limit })
    return { count: r.blobs.length + (r.hasMore ? 1 : 0) }
  },
  create: (pathname, body) => put(pathname, body, { access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: false, ttlDays: PROBLEM_TTL_DAYS }),
}

export async function POST(request) {
  return handleProblem(request, { limits, store, cap, memo, off: process.env.PROBLEM_OFF === '1' })
}

export async function GET() {
  return Response.json({ error: 'POST only' }, { status: 405 })
}
