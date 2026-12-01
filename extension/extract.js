// Reads a job posting out of the page that is open in the tab.
//
// Injected into the page by the popup (chrome.scripting.executeScript) and also
// imported by the Node tests, so it is a plain script with no imports.
//
// Order of trust, best first:
//   1. schema.org JobPosting (JSON-LD): hh.kz, Greenhouse, Lever, most company sites
//   2. the site's own markup (hh.kz, LinkedIn)
//   3. the page title / og:site_name, a guess the user is asked to check

(function (root) {
  const clean = (s) =>
    String(s == null ? '' : s)
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/\s+/g, ' ')
      .replace(/^[\s,;·|–-]+|[\s,;·|–-]+$/g, '')

  const text = (doc, selectors) => {
    for (const sel of selectors) {
      const el = doc.querySelector(sel)
      const t = el && clean(el.textContent)
      if (t) return t
    }
    return ''
  }

  // Plain text with line breaks kept, from HTML or from an element. Parsed in an inert document
  // (DOMParser), so nothing in the page's own markup can run or load.
  const MAX_DESCRIPTION = 8000
  function blockText(root) {
    const parts = []
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) parts.push(child.nodeValue)
        else if (child.nodeType === 1) {
          const tag = child.tagName.toLowerCase()
          if (tag === 'script' || tag === 'style') continue
          if (tag === 'li') parts.push('\n- ')
          if (tag === 'br' || /^(p|div|h[1-6]|ul|ol|tr)$/.test(tag)) parts.push('\n')
          walk(child)
          if (/^(p|div|h[1-6]|li|ul|ol|tr)$/.test(tag)) parts.push('\n')
        }
      }
    }
    walk(root)
    return parts
      .join('')
      .replace(/&nbsp;/g, ' ')
      .split('\n')
      .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, MAX_DESCRIPTION)
  }

  function htmlToText(doc, html) {
    const Parser = (doc.defaultView && doc.defaultView.DOMParser) || (typeof DOMParser !== 'undefined' ? DOMParser : null)
    if (!Parser) return clean(String(html).replace(/<[^>]+>/g, ' ')).slice(0, MAX_DESCRIPTION)
    return blockText(new Parser().parseFromString(String(html), 'text/html').body)
  }

  const meta = (doc, name) => {
    const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)
    return clean(el && el.getAttribute('content'))
  }

  const hostOf = (url) => {
    try {
      return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    } catch {
      return ''
    }
  }

  const isHh = (host) => /(^|\.)hh\.(kz|ru)$/.test(host)
  const isLinkedIn = (host) => host === 'linkedin.com' || host.endsWith('.linkedin.com')

  // ─── Link to save ─────────────────────────────────────────────────────────

  const TRACKING = /^(utm_.*|trackingid|refid|trk|trkinfo|hhtmfrom|hhtmfromlabel|from|query|ref|source|gh_src|lever-source|fbclid|gclid|yclid|mc_cid|mc_eid)$/i

  // The link that goes into the tracker: the vacancy itself, without the
  // search or campaign it was opened from.
  function cleanUrl(pageUrl) {
    let u
    try {
      u = new URL(pageUrl)
    } catch {
      return pageUrl
    }
    const host = hostOf(pageUrl)
    let m
    if (isHh(host) && (m = u.pathname.match(/^\/vacancy\/(\d+)/))) {
      return `https://${host.replace(/^[a-z-]+\.(hh\.(kz|ru))$/, 'hh.$2')}/vacancy/${m[1]}`
    }
    if (isLinkedIn(host)) {
      const id = (u.pathname.match(/^\/jobs\/view\/(?:.*-)?(\d+)\/?$/) || [])[1] || u.searchParams.get('currentJobId')
      if (id && /^\d+$/.test(id)) return `https://www.linkedin.com/jobs/view/${id}/`
    }
    u.hash = ''
    for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key)
    return u.toString()
  }

  // ─── 1. JSON-LD ───────────────────────────────────────────────────────────

  function findJobPosting(node) {
    if (!node || typeof node !== 'object') return null
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findJobPosting(item)
        if (found) return found
      }
      return null
    }
    const type = node['@type']
    if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) return node
    return findJobPosting(node['@graph'])
  }

  const nameOf = (v) => (Array.isArray(v) ? nameOf(v[0]) : v && typeof v === 'object' ? clean(v.name) : clean(v))

  function locationOf(posting) {
    const places = [].concat(posting.jobLocation || [])
    const names = []
    for (const place of places) {
      const a = (place && place.address) || {}
      const name = clean(typeof a === 'string' ? a : a.addressLocality || a.addressRegion || nameOf(a.addressCountry))
        .replace(/^муниципальное образование\s+(город\s+)?/i, '')
      if (name && !names.includes(name)) names.push(name)
    }
    if (String(posting.jobLocationType || '').toUpperCase() === 'TELECOMMUTE' && !names.length) names.push('Remote')
    return names.join(', ')
  }

  function fromJsonLd(doc) {
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      let data
      try {
        data = JSON.parse(script.textContent)
      } catch {
        continue
      }
      const posting = findJobPosting(data)
      if (!posting) continue
      const until = String(posting.validThrough || '').match(/^\d{4}-\d{2}-\d{2}/)
      const posted = String(posting.datePosted || '').match(/^\d{4}-\d{2}-\d{2}/)
      return {
        posted: posted ? posted[0] : '',
        position: clean(posting.title),
        company: nameOf(posting.hiringOrganization),
        location: locationOf(posting),
        description: posting.description ? htmlToText(doc, posting.description) : '',
        deadline: until ? until[0] : '',
      }
    }
    return {}
  }

  // ─── 2. Site markup ───────────────────────────────────────────────────────

  function fromHh(doc) {
    return {
      position: text(doc, ['[data-qa="vacancy-title"]']),
      company: text(doc, ['[data-qa="vacancy-company-name"]', '[data-qa="vacancy-company"]']),
      location: text(doc, ['[data-qa="vacancy-view-raw-address"]', '[data-qa="vacancy-view-location"]']),
      description: (() => {
        const el = doc.querySelector('[data-qa="vacancy-description"]')
        return el ? blockText(el) : ''
      })(),
    }
  }

  // LinkedIn renames its CSS classes often. These are the ones seen on the job
  // page and in the job pane of the search page; the title fallback below
  // ("Role | Company | LinkedIn") covers the rest.
  function fromLinkedIn(doc) {
    return {
      position: text(doc, [
        '.job-details-jobs-unified-top-card__job-title',
        '.jobs-unified-top-card__job-title',
        '.top-card-layout__title',
        '.topcard__title',
      ]),
      company: text(doc, [
        '.job-details-jobs-unified-top-card__company-name',
        '.jobs-unified-top-card__company-name',
        '.topcard__org-name-link',
        '.top-card-layout__card a[href*="/company/"]',
      ]),
      location: text(doc, [
        '.job-details-jobs-unified-top-card__primary-description-container .tvm__text',
        '.jobs-unified-top-card__bullet',
        '.topcard__flavor--bullet',
      ]),
    }
  }

  // ─── 3. Page title ────────────────────────────────────────────────────────

  function fromTitle(doc, host) {
    const title = meta(doc, 'og:title') || clean(doc.title)
    const parts = title.split(/\s+[|–—-]\s+/).map(clean).filter(Boolean)
    const siteName = meta(doc, 'og:site_name')
    const brand = host.split('.').slice(-2, -1)[0] || ''
    return {
      position: parts[0] || '',
      company: siteName || (isLinkedIn(host) ? parts[1] : '') || (brand ? brand[0].toUpperCase() + brand.slice(1) : ''),
    }
  }

  // hh.kz and LinkedIn also serve search results, company pages and feeds. Those are not a vacancy.
  function isVacancyPage(host, pageUrl) {
    const u = new URL(pageUrl)
    if (isHh(host)) return /^\/vacancy\/\d+/.test(u.pathname)
    if (isLinkedIn(host)) return /^\/jobs\/view\//.test(u.pathname) || /^\d+$/.test(u.searchParams.get('currentJobId') || '')
    return true
  }

  // hh.kz lists every vacancy for 30 days and writes that as `validThrough`. It is when the listing
  // expires, not when the employer stops accepting applications, so it is not a deadline.
  // Other lifetimes (14, 17 days...) are chosen by the employer and kept.
  const DAY_MS = 86400000
  const isDefaultHhExpiry = (host, ld) =>
    isHh(host) && ld.posted && ld.deadline && (Date.parse(ld.deadline) - Date.parse(ld.posted)) / DAY_MS === 30

  function sourceOf(host) {
    if (isHh(host)) return 'hh.ru'
    if (isLinkedIn(host)) return 'LinkedIn'
    if (host === 't.me' || host.endsWith('.t.me') || host.endsWith('telegram.org')) return 'Telegram'
    return 'Company website'
  }

  // ─── Public ───────────────────────────────────────────────────────────────

  function extractJob(doc, pageUrl) {
    const host = hostOf(pageUrl)
    if (!isVacancyPage(host, pageUrl)) return { notVacancy: true, job_url: pageUrl }
    const onLinkedInSearch = isLinkedIn(host) && !/^\/jobs\/view\//.test(new URL(pageUrl).pathname)

    // On LinkedIn's search page the JSON-LD (if any) can belong to a different job than the open pane.
    const ld = onLinkedInSearch ? {} : fromJsonLd(doc)
    const site = isHh(host) ? fromHh(doc) : isLinkedIn(host) ? fromLinkedIn(doc) : {}
    const guess = fromTitle(doc, host)

    const pick = (field) => ld[field] || site[field] || ''
    const company = pick('company')
    const position = pick('position')

    return {
      company: company || guess.company || '',
      position: position || guess.position || '',
      location: pick('location').replace(/,\s*$/, ''),
      deadline: isDefaultHhExpiry(host, ld) ? '' : ld.deadline || '',
      description: pick('description'),
      source: sourceOf(host),
      job_url: cleanUrl(pageUrl),
      // Both names came from the page's own data, not from its title.
      confident: Boolean(company && position),
    }
  }

  root.__internshipExtract = extractJob
  if (typeof module !== 'undefined' && module.exports) module.exports = { extractJob, cleanUrl }
})(typeof globalThis !== 'undefined' ? globalThis : this)
