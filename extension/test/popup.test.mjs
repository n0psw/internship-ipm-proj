// Runs popup.js against popup.html in jsdom with a fake `chrome` and `fetch`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

const { extractJob } = createRequire(import.meta.url)('../extract.js')
const html = readFileSync(new URL('../popup.html', import.meta.url), 'utf8')
const popupSource = readFileSync(new URL('../popup.js', import.meta.url), 'utf8')
const hhPage = readFileSync(new URL('./fixtures/hh-vacancy.html', import.meta.url), 'utf8')
const TAB_URL = 'https://almaty.hh.kz/vacancy/140006843?hhtmFrom=vacancy_search_list'

let run = 0
const tick = () => new Promise((r) => setTimeout(r, 20))

// Loads the popup with the given stored session and server behaviour; returns handles to poke at it.
async function openPopup({ stored = {}, tabUrl = TAB_URL, server }) {
  const dom = new JSDOM(html, { url: 'chrome-extension://abc/popup.html' })
  const { document } = dom.window
  const requests = []
  const store = { ...stored }
  const opened = []

  const pageDom = new JSDOM(hhPage, { url: tabUrl })
  globalThis.document = document
  globalThis.chrome = {
    storage: { local: { get: async () => ({ ...store }), set: async (o) => Object.assign(store, o) } },
    permissions: { contains: async () => true, request: async () => true },
    tabs: { query: async () => [{ id: 1, url: tabUrl }], create: async (o) => opened.push(o.url) },
    scripting: {
      // 1st call injects extract.js, 2nd runs the function in the page
      executeScript: async ({ func }) => (func ? [{ result: extractJob(pageDom.window.document, tabUrl) }] : [{}]),
    },
  }
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(/^\/api/, '') + new URL(url).search
    requests.push({ path, method: init.method || 'GET', body: init.body && JSON.parse(init.body), auth: init.headers?.Authorization })
    const { status = 200, json = null } = server(path, init)
    return { ok: status < 400, status, json: async () => json }
  }

  // A data: URL is a fresh module every time (a file URL would be cached and run only once).
  await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(`${popupSource}\n//run ${++run}`)}`)
  await tick()
  return { document, requests, store, opened, visible: () => ['login', 'saved', 'save', 'done'].filter((id) => !document.getElementById(id).hidden) }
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
    status: 'Applied', deadline: null, job_url: 'https://hh.kz/vacancy/140006843',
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
