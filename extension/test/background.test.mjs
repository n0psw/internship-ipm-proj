// Runs background.js with a fake `chrome` and server: the badge follows what is saved.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const libUrl = new URL('../lib.js', import.meta.url).href
const source = readFileSync(new URL('../background.js', import.meta.url), 'utf8').replace("from './lib.js'", `from '${libUrl}'`)

const tick = () => new Promise((r) => setTimeout(r, 20))
let run = 0

const KEYS = [
  { id: 1, key: 'hh:140006843', company: 'KLEESOFT KZ', position: 'HR Intern', status: 'Applied' },
  { id: 2, key: 'linkedin:4454002651', company: 'Visa', position: 'Intern', status: 'Saved' },
]

async function start({ stored = { token: 'T' }, tabs = [], server = () => ({ json: KEYS }) } = {}) {
  const store = { ...stored }
  const handlers = {}
  const event = (name) => ({ addListener: (f) => (handlers[name] ||= []).push(f) })
  const badges = []
  const requests = []

  globalThis.chrome = {
    storage: {
      local: { get: async () => ({ ...store }), set: async (o) => Object.assign(store, o) },
      onChanged: event('storage.changed'),
    },
    tabs: { onUpdated: event('tabs.updated'), onActivated: event('tabs.activated'), query: async () => tabs, get: async (id) => tabs.find((t) => t.id === id) },
    runtime: { onMessage: event('message'), onInstalled: event('installed'), onStartup: event('startup') },
    action: {
      setBadgeText: async (o) => badges.push({ tabId: o.tabId, text: o.text }),
      setBadgeBackgroundColor: async () => {},
      setTitle: async (o) => badges.push({ tabId: o.tabId, title: o.title }),
    },
  }
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(/^\/api/, '')
    requests.push({ url, path, auth: init.headers?.Authorization })
    const { status = 200, json } = server(path)
    return { ok: status < 400, status, json: async () => json }
  }

  await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(`${source}\n//run ${++run}`)}`)
  const fire = async (name, ...args) => {
    for (const f of handlers[name] || []) f(...args)
    await tick()
  }
  const badgeOf = (tabId) => ({
    text: badges.filter((b) => b.tabId === tabId && 'text' in b).pop()?.text,
    title: badges.filter((b) => b.tabId === tabId && 'title' in b).pop()?.title,
  })
  return { store, requests, badges, fire, badgeOf }
}

const fresh = () => ({ saved: { 'hh:140006843': { id: 1, company: 'KLEESOFT KZ', status: 'Applied' } }, savedAt: Date.now() })

test('a saved vacancy gets a check, however the link was reached', async () => {
  const b = await start({ stored: { token: 'T', ...fresh() } })
  for (const url of [
    'https://hh.kz/vacancy/140006843',
    'https://almaty.hh.kz/vacancy/140006843?hhtmFrom=vacancy_search_list&query=%D1%81%D1%82%D0%B0%D0%B6%D0%B5%D1%80',
  ]) {
    await b.fire('tabs.updated', 5, { status: 'complete' }, { id: 5, url })
    assert.equal(b.badgeOf(5).text, '✓', url)
  }
  assert.equal(b.badgeOf(5).title, 'Already in your tracker: KLEESOFT KZ (Applied)')
  assert.equal(b.requests.length, 0) // the cache was fresh
})

test('another vacancy, a non-web page or a tab without a visible address gets no check', async () => {
  const b = await start({ stored: { token: 'T', ...fresh() } })
  await b.fire('tabs.updated', 1, { status: 'complete' }, { id: 1, url: 'https://hh.kz/vacancy/999' })
  await b.fire('tabs.updated', 2, { status: 'complete' }, { id: 2, url: 'chrome://extensions/' })
  await b.fire('tabs.updated', 3, { status: 'complete' }, { id: 3 }) // no permission for that site
  for (const id of [1, 2, 3]) assert.equal(b.badgeOf(id).text, '', `tab ${id}`)
  assert.equal(b.badgeOf(1).title, 'Save this job to Internship Tracker')
})

test('a stale cache is refreshed once, even when several tabs update at the same time', async () => {
  const b = await start({ stored: { token: 'T', saved: {}, savedAt: 0 } })
  await Promise.all([
    b.fire('tabs.updated', 1, { status: 'complete' }, { id: 1, url: 'https://hh.kz/vacancy/140006843' }),
    b.fire('tabs.updated', 2, { status: 'complete' }, { id: 2, url: 'https://www.linkedin.com/jobs/view/4454002651/' }),
  ])
  assert.equal(b.requests.length, 1)
  assert.equal(b.requests[0].path, '/applications/keys')
  assert.equal(b.requests[0].auth, 'Bearer T')
  assert.equal(b.badgeOf(1).text, '✓')
  assert.equal(b.badgeOf(2).text, '✓')
})

test('tab addresses never go to the server', async () => {
  const b = await start({ stored: { token: 'T', saved: {}, savedAt: 0 } })
  await b.fire('tabs.updated', 1, { url: 'https://hh.kz/vacancy/140006843?secret=1' }, { id: 1, url: 'https://hh.kz/vacancy/140006843?secret=1' })
  assert.ok(b.requests.length > 0)
  for (const r of b.requests) assert.equal(r.url.includes('140006843') || r.url.includes('secret'), false, r.url)
})

test('logged out: no request, no check', async () => {
  const b = await start({ stored: { token: '' } })
  await b.fire('tabs.updated', 1, { status: 'complete' }, { id: 1, url: 'https://hh.kz/vacancy/140006843' })
  assert.equal(b.requests.length, 0)
  assert.equal(b.badgeOf(1).text, '')
})

test('an expired token is cleared', async () => {
  const b = await start({ stored: { token: 'OLD', saved: {}, savedAt: 0 }, server: () => ({ status: 401, json: { detail: 'x' } }) })
  await b.fire('tabs.updated', 1, { status: 'complete' }, { id: 1, url: 'https://hh.kz/vacancy/1' })
  assert.equal(b.store.token, '')
})

test('the server being down keeps the old list instead of wiping it', async () => {
  const old = fresh()
  const b = await start({ stored: { token: 'T', saved: old.saved, savedAt: 1 }, server: () => ({ status: 500, json: null }) })
  await b.fire('tabs.updated', 1, { status: 'complete' }, { id: 1, url: 'https://hh.kz/vacancy/140006843' })
  assert.equal(b.badgeOf(1).text, '✓')
})

test('"refresh" from the popup reloads the list and updates every open tab', async () => {
  const tabs = [
    { id: 1, url: 'https://hh.kz/vacancy/140006843' },
    { id: 2, url: 'https://hh.kz/vacancy/555' },
    { id: 3, url: 'https://www.linkedin.com/jobs/view/4454002651/' },
  ]
  const b = await start({ stored: { token: 'T', saved: {}, savedAt: Date.now() }, tabs })
  await b.fire('tabs.updated', 1, { status: 'complete' }, tabs[0])
  assert.equal(b.badgeOf(1).text, '') // nothing saved yet
  await b.fire('message', { type: 'refresh' })
  assert.deepEqual([1, 2, 3].map((id) => b.badgeOf(id).text), ['✓', '', '✓'])
  assert.deepEqual(b.store.saved['hh:140006843'], { id: 1, company: 'KLEESOFT KZ', status: 'Applied' })
})

test('switching to a tab shows its check', async () => {
  const tabs = [{ id: 9, url: 'https://hh.kz/vacancy/140006843' }]
  const b = await start({ stored: { token: 'T', ...fresh() }, tabs })
  await b.fire('tabs.activated', { tabId: 9 })
  assert.equal(b.badgeOf(9).text, '✓')
})
