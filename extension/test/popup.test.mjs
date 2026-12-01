// Runs popup.js against popup.html in jsdom with a fake `chrome` and `fetch`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

import { localDatePlus } from '../lib.js'

const require = createRequire(import.meta.url)
const { extractJob } = require('../extract.js')
const { fillCoverLetter } = require('../fill.js')
const html = readFileSync(new URL('../popup.html', import.meta.url), 'utf8')
// popup.js imports ./lib.js; a data: URL has no base, so point the import at the real file.
const libUrl = new URL('../lib.js', import.meta.url).href
const popupSource = readFileSync(new URL('../popup.js', import.meta.url), 'utf8').replace("from './lib.js'", `from '${libUrl}'`)
const hhPage = readFileSync(new URL('./fixtures/hh-vacancy.html', import.meta.url), 'utf8')
const TAB_URL = 'https://almaty.hh.kz/vacancy/140006843?hhtmFrom=vacancy_search_list'

let run = 0
const tick = () => new Promise((r) => setTimeout(r, 20))

// Loads the popup with the given stored session and server behaviour; returns handles to poke at it.
async function openPopup({ stored = {}, tabUrl = TAB_URL, server, pageEdit = (h) => h }) {
  const dom = new JSDOM(html, { url: 'chrome-extension://abc/popup.html' })
  const { document } = dom.window
  const requests = []
  const store = { ...stored }
  const opened = []
  const messages = []
  const scripts = []

  const pageDom = new JSDOM(pageEdit(hhPage), { url: tabUrl })
  globalThis.document = document
  globalThis.chrome = {
    storage: { local: { get: async () => ({ ...store }), set: async (o) => Object.assign(store, o) } },
    permissions: { contains: async () => true, request: async () => true },
    runtime: { sendMessage: async (m) => messages.push(m) },
    tabs: { query: async () => [{ id: 1, url: tabUrl }], create: async (o) => opened.push(o.url) },
    scripting: {
      // 1st call injects extract.js, 2nd runs the function in the page
      executeScript: async ({ func, args }) => {
        scripts.push({ func: Boolean(func), args })
        if (!func) return [{}]
        if (args) return [{ result: fillCoverLetter(pageDom.window.document, args[0], { overwrite: args[1], isVisible: () => true }) }]
        return [{ result: extractJob(pageDom.window.document, tabUrl) }]
      },
    },
  }
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(/^\/api/, '') + new URL(url).search
    requests.push({ path, method: init.method || 'GET', body: init.body && JSON.parse(init.body), auth: init.headers?.Authorization })
    const { status = 200, json = null, stream = null, headers = {} } = server(path, init)
    const body = stream && {
      getReader() {
        const chunks = [new TextEncoder().encode(stream.map((f) => JSON.stringify(f) + '\n').join(''))]
        return { read: async () => (chunks.length ? { value: chunks.shift(), done: false } : { value: undefined, done: true }) }
      },
    }
    return { ok: status < 400, status, json: async () => json, headers: { get: (name) => headers[name] ?? headers[name.toLowerCase()] ?? null }, body }
  }

  // A data: URL is a fresh module every time (a file URL would be cached and run only once).
  await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(`${popupSource}\n//run ${++run}`)}`)
  await tick()
  return { document, requests, store, opened, messages, scripts, pageDom, visible: () => ['login', 'saved', 'save', 'done'].filter((id) => !document.getElementById(id).hidden) }
}

const fill = (document, values) => {
  for (const [name, value] of Object.entries(values)) document.querySelector(`[name="${name}"]`).value = value
}
const submit = (document, id) => document.getElementById(id).dispatchEvent(new document.defaultView.Event('submit', { cancelable: true }))

test('logged out: shows the login form, logs in and moves on to the save form', async () => {
  const p = await openPopup({
    server: (path) => {
      if (path === '/auth/login') return { json: { access_token: 'T', user: { name: 'A' } } }
      if (path.startsWith('/applications/lookup')) return { json: null }
    },
  })
  assert.deepEqual(p.visible(), ['login'])
  fill(p.document, { email: 'a@b.kz', password: 'secret123' })
  submit(p.document, 'login')
  await tick()
  await tick()
  assert.equal(p.store.token, 'T')
  assert.deepEqual(p.requests[0].body, { email: 'a@b.kz', password: 'secret123' })
  assert.deepEqual(p.visible(), ['save'])
})

test('wrong password shows the server message and stays on login', async () => {
  const p = await openPopup({ server: () => ({ status: 401, json: { detail: 'Invalid email or password' } }) })
  fill(p.document, { email: 'a@b.kz', password: 'nope' })
  submit(p.document, 'login')
  await tick()
  assert.equal(p.document.getElementById('message').textContent, 'Invalid email or password')
  assert.deepEqual(p.visible(), ['login'])
})

test('logged in: prefilled form from the page, sends the token, saves with the clean link', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: (path, init) => (init.method === 'POST' ? { status: 201, json: { id: 1 } } : { json: null }),
  })
  assert.deepEqual(p.visible(), ['save'])
  const get = (n) => p.document.querySelector(`[name="${n}"]`).value
  assert.deepEqual([get('company'), get('position'), get('location'), get('deadline'), get('source')], ['KLEESOFT KZ', 'Стажер в отдел HR', 'Алматы', '', 'hh.ru'])
  assert.equal(p.document.getElementById('guess').hidden, true)
  assert.equal(p.requests[0].path, '/applications/lookup?url=' + encodeURIComponent('https://hh.kz/vacancy/140006843'))
  assert.equal(p.requests[0].auth, 'Bearer T')

  fill(p.document, { status: 'Applied' })
  submit(p.document, 'save')
  await tick()
  const post = p.requests.find((r) => r.method === 'POST')
  assert.deepEqual(post.body, {
    company: 'KLEESOFT KZ', position: 'Стажер в отдел HR', location: 'Алматы', source: 'hh.ru',
    status: 'Applied', deadline: null, follow_up_date: null, job_url: 'https://hh.kz/vacancy/140006843',
  })
  assert.deepEqual(p.visible(), ['done'])
})

test('a vacancy that is already saved shows its status instead of the form', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: () => ({ json: { id: 7, company: 'KLEESOFT KZ', position: 'HR Intern', status: 'Applied' } }),
  })
  assert.deepEqual(p.visible(), ['saved'])
  assert.match(p.document.getElementById('saved-info').textContent, /KLEESOFT KZ.*Applied/)
  p.document.getElementById('open-saved').click()
  assert.deepEqual(p.opened, ['https://internship-ipm-proj.vercel.app'])
})

test('an expired token sends the user back to login with a message', async () => {
  const p = await openPopup({ stored: { token: 'OLD' }, server: () => ({ status: 401, json: { detail: 'Could not validate credentials' } }) })
  assert.deepEqual(p.visible(), ['login'])
  assert.equal(p.store.token, '')
  assert.match(p.document.getElementById('message').textContent, /expired/)
})

test('validation errors from the server are shown next to the save form', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: (path, init) =>
      init.method === 'POST'
        ? { status: 422, json: { detail: [{ loc: ['body', 'company'], msg: 'String should have at least 1 character' }] } }
        : { json: null },
  })
  submit(p.document, 'save')
  await tick()
  assert.equal(p.document.getElementById('message').textContent, 'company: String should have at least 1 character')
  assert.deepEqual(p.visible(), ['save'])
})

test('browser-internal pages ask the user to open a job page', async () => {
  const p = await openPopup({ stored: { token: 'T' }, tabUrl: 'chrome://extensions/', server: () => ({ json: null }) })
  assert.deepEqual(p.visible(), [])
  assert.match(p.document.getElementById('message').textContent, /Open a job page/)
  assert.equal(p.requests.length, 0)
})

test('a search page on hh.kz asks for a single vacancy and calls no API', async () => {
  const p = await openPopup({ stored: { token: 'T' }, tabUrl: 'https://hh.kz/search/vacancy?text=intern', server: () => ({ json: null }) })
  assert.deepEqual(p.visible(), [])
  assert.match(p.document.getElementById('message').textContent, /not a single vacancy/)
  assert.equal(p.requests.length, 0)
})

// ─── quick actions on an already saved vacancy ────────────────────────────────

const saved = (over = {}) => ({ id: 7, company: 'KLEESOFT KZ', position: 'HR Intern', status: 'Saved', follow_up_date: null, ...over })
const click = (document, id) => document.getElementById(id).click()

test('Saved vacancy: "Mark as Applied" moves it, updates the text and tells the background worker', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: (path, init) => (init.method === 'PATCH' ? { json: saved({ status: 'Applied' }) } : { json: saved() }),
  })
  const advance = p.document.getElementById('advance')
  assert.equal(advance.hidden, false)
  assert.equal(advance.textContent, 'Mark as Applied')
  click(p.document, 'advance')
  await tick()
  const patch = p.requests.find((r) => r.method === 'PATCH')
  assert.equal(patch.path, '/applications/7')
  assert.deepEqual(patch.body, { status: 'Applied' })
  assert.match(p.document.getElementById('saved-info').textContent, /Status: Applied/)
  assert.equal(p.document.getElementById('message').textContent, 'Moved to Applied.')
  assert.equal(p.document.getElementById('advance').textContent, 'Mark as Interview')
  assert.deepEqual(p.messages, [{ type: 'refresh' }])
})

test('Interview and later: no further "advance" button', async () => {
  for (const status of ['Interview', 'Offer', 'Rejected']) {
    const p = await openPopup({ stored: { token: 'T' }, server: () => ({ json: saved({ status }) }) })
    assert.equal(p.document.getElementById('advance').hidden, true, status)
  }
})

test('"Follow up in 7 days" sets the date a week from today and shows it', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: (path, init) => (init.method === 'PATCH' ? { json: saved({ follow_up_date: init.body && JSON.parse(init.body).follow_up_date }) } : { json: saved() }),
  })
  click(p.document, 'follow-up')
  await tick()
  const expected = localDatePlus(7)
  assert.deepEqual(p.requests.find((r) => r.method === 'PATCH').body, { follow_up_date: expected })
  assert.equal(p.document.getElementById('message').textContent, `We will remind you on ${expected}.`)
  assert.match(p.document.getElementById('saved-info').textContent, new RegExp(`Follow-up: ${expected}`))
})

test('a failed quick action shows the server message and keeps the old state', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: (path, init) => (init.method === 'PATCH' ? { status: 500, json: { detail: 'Server error' } } : { json: saved() }),
  })
  click(p.document, 'advance')
  await tick()
  assert.equal(p.document.getElementById('message').textContent, 'Server error')
  assert.match(p.document.getElementById('saved-info').textContent, /Status: Saved/)
  assert.deepEqual(p.messages, [])
})

test('the follow-up checkbox on the save form sets the reminder date', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: (path, init) => (init.method === 'POST' ? { status: 201, json: { id: 1 } } : { json: null }),
  })
  p.document.querySelector('[name="followup"]').checked = true
  submit(p.document, 'save')
  await tick()
  assert.equal(p.requests.find((r) => r.method === 'POST').body.follow_up_date, localDatePlus(7))
  assert.deepEqual(p.messages, [{ type: 'refresh' }])
})

// ─── cover letter on hh.kz ────────────────────────────────────────────────────

const DESCRIPTION = 'Ищем начинающего специалиста в HR. Нужны аккуратность и желание учиться. Опыт не обязателен. Будешь работать с кандидатами и документами.'
const withDescription = (h) => h.replace('<p>Ищем начинающего специалиста</p>', `<p>${DESCRIPTION}</p>`)
const withLetterField = (h) => withDescription(h).replace('</body>', '<div role="dialog"><textarea id="letter" placeholder="Ваше сопроводительное письмо…"></textarea><button id="send" type="submit">Откликнуться</button></div></body>')
const LETTER_FRAMES = [{ t: 'text', d: 'Здравствуйте! ' }, { t: 'text', d: 'Меня заинтересовала стажировка.' }, { t: 'done' }]

const letterServer = (over = {}) => (path, init) => {
  if (path === '/cv/letter') return over.letter ?? { stream: LETTER_FRAMES, headers: { 'X-Remaining-Requests': '17' } }
  return init.method === 'POST' ? { status: 201, json: { id: 1 } } : { json: null }
}
const visibleLetter = (p) => !p.document.getElementById('letter').hidden
const clickBtn = (p, id) => p.document.getElementById(id).click()

test('the cover-letter block appears for hh.kz vacancies, in the save and the already-saved view', async () => {
  const fresh = await openPopup({ stored: { token: 'T' }, server: letterServer(), pageEdit: withDescription })
  assert.deepEqual(fresh.visible(), ['save'])
  assert.equal(visibleLetter(fresh), true)
  const saved = await openPopup({ stored: { token: 'T' }, server: () => ({ json: { id: 7, company: 'K', position: 'P', status: 'Saved' } }), pageEdit: withDescription })
  assert.deepEqual(saved.visible(), ['saved'])
  assert.equal(visibleLetter(saved), true)
})

test('no cover-letter block on other sites, when logged out, or on a page that is not a vacancy', async () => {
  const other = await openPopup({ stored: { token: 'T' }, tabUrl: 'https://kaspi.kz/careers/backend', server: letterServer(), pageEdit: withDescription })
  assert.equal(visibleLetter(other), false)
  const loggedOut = await openPopup({ server: letterServer() })
  assert.equal(visibleLetter(loggedOut), false)
  const search = await openPopup({ stored: { token: 'T' }, tabUrl: 'https://hh.kz/search/vacancy?text=intern', server: letterServer() })
  assert.equal(visibleLetter(search), false)
})

test('writing the letter sends the vacancy text from the page and streams the answer into the box', async () => {
  const p = await openPopup({ stored: { token: 'T' }, server: letterServer(), pageEdit: withDescription })
  clickBtn(p, 'write-letter')
  await tick()
  const request = p.requests.find((r) => r.path === '/cv/letter')
  assert.equal(request.method, 'POST')
  assert.equal(request.auth, 'Bearer T')
  assert.deepEqual(request.body, { vacancy_text: DESCRIPTION, company: 'KLEESOFT KZ', position: 'Стажер в отдел HR' })
  assert.equal(p.document.getElementById('letter-text').value, 'Здравствуйте! Меня заинтересовала стажировка.')
  assert.equal(p.document.getElementById('letter-out').hidden, false)
  assert.match(p.document.getElementById('message').textContent, /Letter ready.*17 requests left today/)
  assert.equal(p.document.getElementById('write-letter').disabled, false)
})

test('"Fill the letter field" types the text into the field on the page and nothing else', async () => {
  const p = await openPopup({ stored: { token: 'T' }, server: letterServer(), pageEdit: withLetterField })
  clickBtn(p, 'write-letter')
  await tick()
  let clicked = 0
  let submitted = 0
  const page = p.pageDom.window.document
  page.addEventListener('click', () => clicked++, true)
  page.addEventListener('submit', () => submitted++, true)
  clickBtn(p, 'fill-letter')
  await tick()
  assert.equal(page.getElementById('letter').value, 'Здравствуйте! Меня заинтересовала стажировка.')
  assert.equal(clicked + submitted, 0)
  assert.match(p.document.getElementById('message').textContent, /The letter is in the field.*send the response yourself/)
  const fillCall = p.scripts.find((s) => s.args)
  assert.deepEqual(fillCall.args, ['Здравствуйте! Меня заинтересовала стажировка.', false])
})

test('an edited letter is what gets filled', async () => {
  const p = await openPopup({ stored: { token: 'T' }, server: letterServer(), pageEdit: withLetterField })
  clickBtn(p, 'write-letter')
  await tick()
  p.document.getElementById('letter-text').value = 'Моя версия письма.'
  clickBtn(p, 'fill-letter')
  await tick()
  assert.equal(p.pageDom.window.document.getElementById('letter').value, 'Моя версия письма.')
})

test('no letter field open yet: the person is told to open it themselves', async () => {
  const p = await openPopup({ stored: { token: 'T' }, server: letterServer(), pageEdit: withDescription })
  clickBtn(p, 'write-letter')
  await tick()
  clickBtn(p, 'fill-letter')
  await tick()
  assert.match(p.document.getElementById('message').textContent, /No letter field is open.*Open it yourself/)
})

test('text already in the field is replaced only after a second press', async () => {
  const p = await openPopup({ stored: { token: 'T' }, server: letterServer(), pageEdit: withLetterField })
  clickBtn(p, 'write-letter')
  await tick()
  const field = p.pageDom.window.document.getElementById('letter')
  field.value = 'Уже написанный мной текст'
  clickBtn(p, 'fill-letter')
  await tick()
  assert.equal(field.value, 'Уже написанный мной текст')
  assert.match(p.document.getElementById('message').textContent, /already has text/)
  clickBtn(p, 'fill-letter')
  await tick()
  assert.equal(field.value, 'Здравствуйте! Меня заинтересовала стажировка.')
  assert.deepEqual(p.scripts.filter((s) => s.args).map((s) => s.args[1]), [false, true])
})

test('no saved CV: the server message is shown with a way to open CV Lab', async () => {
  const p = await openPopup({
    stored: { token: 'T' },
    server: letterServer({ letter: { status: 409, json: { detail: 'Save your CV first: in CV Lab press "Save as my CV".' } } }),
    pageEdit: withDescription,
  })
  clickBtn(p, 'write-letter')
  await tick()
  assert.match(p.document.getElementById('message').textContent, /Save your CV first/)
  assert.equal(p.document.getElementById('letter-out').hidden, true)
  assert.equal(p.document.getElementById('open-cvlab').hidden, false)
  clickBtn(p, 'open-cvlab')
  assert.deepEqual(p.opened, ['https://internship-ipm-proj.vercel.app/cv'])
})

test('a page without a vacancy text writes nothing and asks for nothing', async () => {
  const p = await openPopup({ stored: { token: 'T' }, server: letterServer() }) // the fixture description is too short
  clickBtn(p, 'write-letter')
  await tick()
  assert.match(p.document.getElementById('message').textContent, /no vacancy text/)
  assert.equal(p.requests.some((r) => r.path === '/cv/letter'), false)
})

test('an error while writing is shown; an expired session goes back to login', async () => {
  const failing = await openPopup({
    stored: { token: 'T' },
    server: letterServer({ letter: { stream: [{ t: 'error', d: 'The AI service is busy right now. Try again in a minute.' }] } }),
    pageEdit: withDescription,
  })
  clickBtn(failing, 'write-letter')
  await tick()
  assert.equal(failing.document.getElementById('message').textContent, 'The AI service is busy right now. Try again in a minute.')
  assert.equal(failing.document.getElementById('letter-out').hidden, true)

  const expired = await openPopup({ stored: { token: 'OLD' }, server: letterServer({ letter: { status: 401, json: { detail: 'x' } } }), pageEdit: withDescription })
  clickBtn(expired, 'write-letter')
  await tick()
  assert.deepEqual(expired.visible(), ['login'])
  assert.equal(visibleLetter(expired), false)
})

test('Copy puts the letter on the clipboard', async () => {
  const copied = []
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t) => copied.push(t) } }, configurable: true })
  const p = await openPopup({ stored: { token: 'T' }, server: letterServer(), pageEdit: withDescription })
  clickBtn(p, 'write-letter')
  await tick()
  clickBtn(p, 'copy-letter')
  await tick()
  assert.deepEqual(copied, ['Здравствуйте! Меня заинтересовала стажировка.'])
})
