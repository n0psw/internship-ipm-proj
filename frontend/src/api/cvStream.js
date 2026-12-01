// Calls POST /api/cv/{step} and reads the answer as it streams in.
// The server sends newline-delimited JSON: {t:"text",d}, {t:"done"}, {t:"error",d,keep}.

export class CvError extends Error {
  constructor(message, { keep = false, status = 0, data = null } = {}) {
    super(message)
    this.keep = keep // the text received so far is still worth showing
    // Same shape as an axios error, so errorMessage() in api/client.js can read FastAPI's `detail`.
    this.response = { status, data }
  }
}

// Splits what has arrived so far into complete frames and the unfinished rest.
export function parseFrames(buffer) {
  const lines = buffer.split('\n')
  const rest = lines.pop()
  const frames = []
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      frames.push(JSON.parse(line))
    } catch {
      // a damaged line is skipped rather than breaking the whole answer
    }
  }
  return { frames, rest }
}

export async function streamCv(step, body, { onText, signal } = {}) {
  const token = localStorage.getItem('token')
  let res
  try {
    res = await fetch(`/api/cv/${step}`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    })
  } catch (err) {
    if (err.name === 'AbortError') throw err
    throw new CvError('Cannot reach the server')
  }

  if (!res.ok) {
    const data = await res.json().catch(() => null)
    if (res.status === 401) {
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      window.location.href = '/login'
    }
    throw new CvError('', { status: res.status, data })
  }

  const remaining = Number(res.headers.get('X-Remaining-Requests'))
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let finished = false
  for (;;) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done })
    const { frames, rest } = parseFrames(done ? buffer + '\n' : buffer)
    buffer = rest
    for (const frame of frames) {
      if (frame.t === 'text') onText?.(frame.d)
      else if (frame.t === 'done') finished = true
      else if (frame.t === 'error') throw new CvError(frame.d, { keep: Boolean(frame.keep) })
    }
    if (done) break
  }
  if (!finished) throw new CvError('The connection was interrupted before the answer was finished.', { keep: true })
  return { remaining: Number.isFinite(remaining) ? remaining : null }
}
