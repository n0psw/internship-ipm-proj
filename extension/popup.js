// The toolbar popup: log in once, then one click saves the job on the open tab.

const DEFAULT_APP_URL = 'https://internship-ipm-proj.vercel.app'
const SOURCES = ['hh.ru', 'LinkedIn', 'Telegram', 'Company website', 'University', 'Referral', 'Other']
const REQUEST_TIMEOUT_MS = 60_000 // a free-tier backend can take a while to wake up

const $ = (id) => document.getElementById(id)
const views = ['login', 'saved', 'save', 'done'].map((id) => $(id))

let session = { appUrl: DEFAULT_APP_URL, token: '', user: null }

// ─── Storage and API ────────────────────────────────────────────────────────

async function loadSession() {
  const stored = await chrome.storage.local.get(['appUrl', 'token', 'user'])
  session = { appUrl: stored.appUrl || DEFAULT_APP_URL, token: stored.token || '', user: stored.user || null }
}

const saveSession = (patch) => {
  session = { ...session, ...patch }
  return chrome.storage.local.set(session)
}

class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

// FastAPI sends `detail` as a string, or as a list of {loc, msg} for validation errors.
function detailMessage(detail) {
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

async function api(path, { method = 'GET', body } = {}) {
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
  if (!res.ok) {
    throw new ApiError(detailMessage(data?.detail) || `Server error (${res.status})`, res.status)
  }
  return data
}

// The popup can only call servers it has been granted access to.
async function ensureAccess(appUrl) {
  const origins = [`${new URL(appUrl).origin}/*`]
  if (await chrome.permissions.contains({ origins })) return true
  return chrome.permissions.request({ origins })
}

// ─── Screens ────────────────────────────────────────────────────────────────

function show(view) {
  for (const el of views) el.hidden = el !== view
  $('logout').hidden = !session.token
}

function say(text, kind = 'error') {
  const el = $('message')
  el.textContent = text
  el.className = kind === 'info' ? 'info' : ''
  el.hidden = !text
}

const openTracker = () => chrome.tabs.create({ url: session.appUrl })
$('open-saved').addEventListener('click', openTracker)
$('open-done').addEventListener('click', openTracker)

function logout() {
  saveSession({ token: '', user: null })
  say('')
  show($('login'))
}
$('logout').addEventListener('click', logout)

function expire() {
  logout()
  say('Your session expired. Log in again.')
}

// ─── Server address ─────────────────────────────────────────────────────────

const serverForm = $('server-form')
serverForm.elements.appUrl.value = DEFAULT_APP_URL

serverForm.addEventListener('submit', async (e) => {
  e.preventDefault()
  let appUrl
  try {
    appUrl = new URL(serverForm.elements.appUrl.value.trim()).href.replace(/\/+$/, '')
  } catch {
    return say('Enter a full address, for example https://your-app.vercel.app')
  }
  if (!(await ensureAccess(appUrl))) return say('The extension needs permission to talk to that address.')
  await saveSession({ appUrl, token: '', user: null })
  say('Address saved. Log in again.', 'info')
  show($('login'))
})

// ─── Log in ─────────────────────────────────────────────────────────────────

$('login').addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.currentTarget
  const button = form.querySelector('button')
  say('')
  button.disabled = true
  try {
    if (!(await ensureAccess(session.appUrl))) throw new ApiError('The extension needs permission to talk to your server.')
    const data = await api('/auth/login', {
      method: 'POST',
      body: { email: form.elements.email.value, password: form.elements.password.value },
    })
    await saveSession({ token: data.access_token, user: data.user })
    form.reset()
    await start()
  } catch (err) {
    say(err.message)
  } finally {
    button.disabled = false
  }
})

// ─── The job on the open tab ────────────────────────────────────────────────

async function readTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (!tab?.url || !/^https?:/.test(tab.url)) return { tab, job: null }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['extract.js'] })
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => globalThis.__internshipExtract(document, location.href),
    })
    return { tab, job: result?.result || null }
  } catch {
    return { tab, job: null } // browser pages, the Web Store, PDFs viewers: not readable
  }
}

function fillSaveForm(job, tab) {
  const form = $('save')
  form.elements.company.value = job?.company || ''
  form.elements.position.value = job?.position || ''
  form.elements.location.value = job?.location || ''
  form.elements.deadline.value = job?.deadline || ''
  form.elements.source.replaceChildren(
    ...SOURCES.map((name) => Object.assign(document.createElement('option'), { textContent: name })),
  )
  form.elements.source.value = job?.source || 'Other'
  form.elements.status.value = 'Saved'
  $('guess').hidden = Boolean(job?.confident)
  const url = job?.job_url || tab.url
  $('url').textContent = url
  $('url').title = url
  form.dataset.url = url
}

async function start() {
  await loadSession()
  serverForm.elements.appUrl.value = session.appUrl
  if (!session.token) return show($('login'))

  show(null)
  say('Reading the page…', 'info')
  const { tab, job } = await readTab()
  if (!tab?.url || !/^https?:/.test(tab.url)) return say('Open a job page in this tab, then click the icon again.', 'info')

  if (job?.notVacancy) return say('This page is not a single vacancy. Open the vacancy itself, then click the icon again.', 'info')

  try {
    const existing = await api(`/applications/lookup?url=${encodeURIComponent(job?.job_url || tab.url)}`)
    if (existing) {
      $('saved-info').textContent = `${existing.company}, ${existing.position}. Status: ${existing.status}.`
      say('')
      return show($('saved'))
    }
  } catch (err) {
    if (err.status === 401) return expire()
    return say(err.message)
  }

  say('')
  fillSaveForm(job, tab)
  show($('save'))
}

// ─── Save ───────────────────────────────────────────────────────────────────

$('save').addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.currentTarget
  const f = form.elements
  const button = $('save-button')
  say('')
  button.disabled = true
  try {
    await api('/applications', {
      method: 'POST',
      body: {
        company: f.company.value,
        position: f.position.value,
        location: f.location.value,
        source: f.source.value,
        status: f.status.value,
        deadline: f.deadline.value || null,
        job_url: form.dataset.url,
      },
    })
    show($('done'))
  } catch (err) {
    if (err.status === 401) return expire()
    say(err.message)
  } finally {
    button.disabled = false
  }
})

start()
