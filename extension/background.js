// Puts a green check on the toolbar icon when the tab shows a vacancy that is already in the tracker.
//
// It keeps a local copy of the user's saved job links (as match keys) and compares the tab with it.
// Tab addresses never leave the browser. The worker can only see addresses on the sites listed
// under host_permissions in manifest.json (hh.kz, hh.ru, linkedin.com); elsewhere there is no badge.

import { apiFetch, jobUrlKey, loadSession } from './lib.js'

const STALE_MS = 5 * 60 * 1000
const GREEN = '#23744b'
const DEFAULT_TITLE = 'Save this job to Internship Tracker'

let refreshing = null

async function readCache() {
  const { saved, savedAt } = await chrome.storage.local.get(['saved', 'savedAt'])
  return { saved: saved || {}, savedAt: savedAt || 0 }
}

// Downloads the saved job keys. Concurrent calls share one request.
export function refreshSaved() {
  refreshing ||= (async () => {
    const session = await loadSession()
    if (!session.token) return chrome.storage.local.set({ saved: {}, savedAt: 0 })
    try {
      const list = await apiFetch(session, '/applications/keys')
      const saved = {}
      for (const item of list) saved[item.key] = { id: item.id, company: item.company, status: item.status } // newest wins
      await chrome.storage.local.set({ saved, savedAt: Date.now() })
    } catch (err) {
      if (err.status === 401) await chrome.storage.local.set({ token: '', user: null, saved: {}, savedAt: 0 })
      // any other failure: keep the old copy, try again later
    }
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

async function showBadge(tabId, url) {
  let { saved, savedAt } = await readCache()
  if (url && Date.now() - savedAt > STALE_MS) {
    await refreshSaved()
    ;({ saved } = await readCache())
  }
  const hit = url && /^https?:/.test(url) ? saved[jobUrlKey(url)] : null
  try {
    await chrome.action.setBadgeText({ tabId, text: hit ? '✓' : '' })
    await chrome.action.setBadgeBackgroundColor({ tabId, color: GREEN })
    await chrome.action.setTitle({ tabId, title: hit ? `Already in your tracker: ${hit.company} (${hit.status})` : DEFAULT_TITLE })
  } catch {
    // the tab was closed in the meantime
  }
}

async function showBadgeOnAllTabs() {
  for (const tab of await chrome.tabs.query({})) if (tab.id != null) await showBadge(tab.id, tab.url)
}

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.status === 'complete') showBadge(tabId, tab.url)
})
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    showBadge(tabId, (await chrome.tabs.get(tabId)).url)
  } catch {
    // closed
  }
})

// The popup says so after it saved or changed something; a login or a server change does too.
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'refresh') refreshSaved().then(showBadgeOnAllTabs)
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.token || changes.appUrl)) refreshSaved().then(showBadgeOnAllTabs)
})

chrome.runtime.onInstalled.addListener(() => refreshSaved().then(showBadgeOnAllTabs))
chrome.runtime.onStartup.addListener(() => refreshSaved().then(showBadgeOnAllTabs))
