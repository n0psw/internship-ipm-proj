import { ApiError, DEFAULT_APP_URL, apiFetch, loadSession, localDatePlus, streamNdjson } from './lib.js'

const SOURCES = ['hh.ru', 'LinkedIn', 'Telegram', 'Company website', 'University', 'Referral', 'Other']
const NEXT_STATUS = { Saved: 'Applied', Applied: 'Interview' } // the one step the popup offers
const FOLLOW_UP_DAYS = 7

const $ = (id) => document.getElementById(id)
const views = ['login', 'saved', 'save', 'done'].map((id) => $(id))

let session = { appUrl: DEFAULT_APP_URL, token: '', user: null }
let current = null // the saved application shown in the "already saved" view
let pageJob = null // what was read from the open page
let pageTab = null
let overwriteNext = false // the letter field already had text and the person agreed to replace it

const api = (path, options) => apiFetch(session, path, options)

const saveSession = (patch) => {
  session = { ...session, ...patch }
  return chrome.storage.local.set(session)
}

// The toolbar badge follows what is saved. The background worker refreshes its copy when told.
const tellBackground = () => chrome.runtime?.sendMessage?.({ type: 'refresh' })?.catch?.(() => {})

// The popup can only call servers it has been granted access to.
async function ensureAccess(appUrl) {
  const origins = [`${new URL(appUrl).origin}/*`]
  if (await chrome.permissions.contains({ origins })) return true
  return chrome.permissions.request({ origins })
}

// ─── Screens ────────────────────────────────────────────────────────────────

// The cover-letter block belongs to hh.kz vacancies, next to the save / already-saved views.
const hasLetterSupport = () => Boolean(session.token && pageJob && pageJob.source === 'hh.ru' && !pageJob.notVacancy)

function show(view) {
  for (const el of views) el.hidden = el !== view
  $('logout').hidden = !session.token
  $('letter').hidden = !(hasLetterSupport() && (view === $('save') || view === $('saved') || view === $('done')))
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
  form.elements.followup.checked = false
  $('guess').hidden = Boolean(job?.confident)
  const url = job?.job_url || tab.url
  $('url').textContent = url
  $('url').title = url
  form.dataset.url = url
}

async function start() {
  session = await loadSession()
  serverForm.elements.appUrl.value = session.appUrl
  if (!session.token) return show($('login'))

  show(null)
  say('Reading the page…', 'info')
  const { tab, job } = await readTab()
  pageJob = job
  pageTab = tab
  if (!tab?.url || !/^https?:/.test(tab.url)) return say('Open a job page in this tab, then click the icon again.', 'info')

  if (job?.notVacancy) return say('This page is not a single vacancy. Open the vacancy itself, then click the icon again.', 'info')

  try {
    const existing = await api(`/applications/lookup?url=${encodeURIComponent(job?.job_url || tab.url)}`)
    if (existing) {
      current = existing
      renderSaved()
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

// ─── Already saved: quick actions ───────────────────────────────────────────

function renderSaved() {
  const day = current.follow_up_date ? ` Follow-up: ${current.follow_up_date}.` : ''
  $('saved-info').textContent = `${current.company}, ${current.position}. Status: ${current.status}.${day}`
  const next = NEXT_STATUS[current.status]
  $('advance').hidden = !next
  if (next) $('advance').textContent = `Mark as ${next}`
}

async function quickAction(button, body, done) {
  say('')
  button.disabled = true
  try {
    current = await api(`/applications/${current.id}`, { method: 'PATCH', body })
    renderSaved()
    say(done(current), 'info')
    tellBackground()
  } catch (err) {
    if (err.status === 401) return expire()
    say(err.message)
  } finally {
    button.disabled = false
  }
}

$('advance').addEventListener('click', (e) =>
  quickAction(e.currentTarget, { status: NEXT_STATUS[current.status] }, (app) => `Moved to ${app.status}.`),
)
$('follow-up').addEventListener('click', (e) =>
  quickAction(e.currentTarget, { follow_up_date: localDatePlus(FOLLOW_UP_DAYS) }, (app) => `We will remind you on ${app.follow_up_date}.`),
)

// ─── Cover letter (hh.kz) ───────────────────────────────────────────────────

async function writeLetter() {
  say('')
  $('open-cvlab').hidden = true
  if (!pageJob || (pageJob.description || '').length < 50) {
    return say('This page has no vacancy text to write the letter from. Open the vacancy page itself.')
  }
  const button = $('write-letter')
  const box = $('letter-text')
  button.disabled = true
  box.value = ''
  $('letter-out').hidden = false
  overwriteNext = false
  let received = ''
  try {
    const { remaining } = await streamNdjson(
      session,
      '/cv/letter',
      { vacancy_text: pageJob.description, company: pageJob.company || null, position: pageJob.position || null },
      (piece) => {
        received += piece
        box.value = received
      },
    )
    say(remaining == null ? 'Letter ready. Read it and edit it before you use it.' : `Letter ready. Read it and edit it before you use it. ${remaining} requests left today.`, 'info')
  } catch (err) {
    if (err.status === 401) return expire()
    if (!received) $('letter-out').hidden = true
    say(err.message)
    if (err.status === 409) $('open-cvlab').hidden = false // no saved CV yet
  } finally {
    button.disabled = false
  }
}
$('write-letter').addEventListener('click', writeLetter)
$('open-cvlab').addEventListener('click', () => chrome.tabs.create({ url: `${session.appUrl}/cv` }))

$('copy-letter').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('letter-text').value)
    say('Copied.', 'info')
  } catch {
    say('Could not copy. Select the text and copy it by hand.')
  }
})

// Types the letter into the open page. Only text: nothing on the page is clicked or sent.
async function fillLetter() {
  const text = $('letter-text').value.trim()
  if (!text || !pageTab) return
  say('')
  try {
    await chrome.scripting.executeScript({ target: { tabId: pageTab.id }, files: ['fill.js'] })
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: pageTab.id },
      func: (letter, overwrite) => globalThis.__internshipFillLetter(document, letter, { overwrite }),
      args: [text, overwriteNext],
    })
    const outcome = result?.result || { status: 'not_found' }
    overwriteNext = outcome.status === 'not_empty'
    if (outcome.status === 'filled') {
      say(`The letter is in the field${outcome.truncated ? ' (shortened to the field’s limit)' : ''}. Read it, then send the response yourself.`, 'info')
    } else if (outcome.status === 'not_empty') {
      say('The field already has text. Press Fill again to replace it.', 'info')
    } else if (outcome.status === 'ambiguous') {
      say('Several fields look like a cover letter. Click into the right one on the page, then press Fill again.')
    } else {
      say('No letter field is open on the page. Open it yourself first (on hh: the response window or «Написать сопроводительное»), or click into the field, then press Fill again.')
    }
  } catch {
    say('Could not reach the page. Reload the vacancy page and try again.')
  }
}
$('fill-letter').addEventListener('click', fillLetter)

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
        follow_up_date: f.followup.checked ? localDatePlus(FOLLOW_UP_DAYS) : null,
        job_url: form.dataset.url,
      },
    })
    tellBackground()
    show($('done'))
  } catch (err) {
    if (err.status === 401) return expire()
    say(err.message)
  } finally {
    button.disabled = false
  }
})

start()
