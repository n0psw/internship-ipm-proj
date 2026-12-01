// Shared by the popup and the background worker (ES module).
// Nothing here keeps state between calls: the popup test loads these functions into several fresh pages.

export const DEFAULT_APP_URL = 'https://internship-ipm-proj.vercel.app'
const REQUEST_TIMEOUT_MS = 60_000 // a free-tier backend can take a while to wake up

// ─── Same vacancy, same key ─────────────────────────────────────────────────
// A copy of backend/job_urls.py. Both are run against backend/tests/job_url_cases.json,
// so if you change one, change the other and regenerate that file.

const TRACKING = new Set([
  'trackingid', 'refid', 'trk', 'trkinfo', 'hhtmfrom', 'hhtmfromlabel', 'from', 'query',
  'ref', 'source', 'gh_src', 'lever-source', 'fbclid', 'gclid', 'yclid', 'mc_cid', 'mc_eid',
])

const decode = (s) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '))
  } catch {
    return s
  }
}

// Python's quote_plus: only letters, digits and _.-~ stay as they are.
const encode = (s) =>
  encodeURIComponent(s)
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, '+')

export function jobUrlKey(url) {
  const given = String(url ?? '').trim()
  let u
  try {
    u = new URL(given.includes('://') ? given : 'https://' + given)
  } catch {
    return given.toLowerCase() // not a link at all; matches nothing that was saved
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  let path
  try {
    path = decodeURIComponent(u.pathname)
  } catch {
    path = u.pathname
  }
  path = path.replace(/\/+$/, '')
  const params = u.search
    .slice(1)
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf('=')
      return i < 0 ? [decode(pair), ''] : [decode(pair.slice(0, i)), decode(pair.slice(i + 1))]
    })

  let m
  if (/(^|\.)hh\.(kz|ru)$/.test(host) && (m = path.match(/^\/vacancy\/(\d+)/))) return `hh:${m[1]}`

  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    if ((m = path.match(/^\/jobs\/view\/(?:.*-)?(\d+)$/))) return `linkedin:${m[1]}`
    const current = params.filter(([k]) => k === 'currentJobId').map(([, v]) => v).pop()
    if (current && /^\d+$/.test(current)) return `linkedin:${current}`
  }

  const kept = params
    .filter(([k]) => !k.toLowerCase().startsWith('utm_') && !TRACKING.has(k.toLowerCase()))
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
  return `${host}${path}` + (kept.length ? `?${kept.map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&')}` : '')
}

// "2026-12-08": today plus n days, as the calendar date on the user's own clock.
export function localDatePlus(days, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// ─── Session and server ─────────────────────────────────────────────────────

export async function loadSession() {
  const stored = await chrome.storage.local.get(['appUrl', 'token', 'user'])
  return { appUrl: stored.appUrl || DEFAULT_APP_URL, token: stored.token || '', user: stored.user || null }
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

// FastAPI sends `detail` as a string, or as a list of {loc, msg} for validation errors.
export function detailMessage(detail) {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail.length) {
    return detail
      .map((d) => {
        const field = d.loc?.[d.loc.length - 1]
        const msg = String(d.msg || '').replace(/^Value error, /, '')
        return field && field !== 'body' ? `${String(field).replace(/_/g, ' ')}: ${msg}` : msg
      })
      .join('. ')
  }
  return ''
}

export async function apiFetch(session, path, { method = 'GET', body } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let res
  try {
    res = await fetch(`${session.appUrl}/api${path}`, {
      method,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(`Cannot reach ${session.appUrl}. If the server was asleep, try again in a minute.`)
  } finally {
    clearTimeout(timer)
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(detailMessage(data?.detail) || `Server error (${res.status})`, res.status)
  return data
}

// POST that answers as newline-delimited JSON frames: {t:"text",d}, {t:"done"}, {t:"error",d}.
// Calls onText with each piece; resolves with how many requests are left today.
export async function streamNdjson(session, path, body, onText) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let res
  try {
    res = await fetch(`${session.appUrl}/api${path}`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}) },
      body: JSON.stringify(body),
    })
  } catch {
    clearTimeout(timer)
    throw new ApiError(`Cannot reach ${session.appUrl}. If the server was asleep, try again in a minute.`)
  }
  try {
    if (!res.ok) {
      const data = await res.json().catch(() => null)
      throw new ApiError(detailMessage(data?.detail) || `Server error (${res.status})`, res.status)
    }
    const remaining = Number(res.headers.get('X-Remaining-Requests'))
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finished = false
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done })
      const lines = (done ? buffer + '\n' : buffer).split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        let frame
        try {
          frame = JSON.parse(line)
        } catch {
          continue
        }
        if (frame.t === 'text') onText?.(frame.d)
        else if (frame.t === 'done') finished = true
        else if (frame.t === 'error') throw new ApiError(frame.d)
      }
      if (done) break
    }
    if (!finished) throw new ApiError('The connection was interrupted before the letter was finished.')
    return { remaining: Number.isFinite(remaining) ? remaining : null }
  } finally {
    clearTimeout(timer)
  }
}
