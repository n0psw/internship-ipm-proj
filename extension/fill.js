// Puts a cover letter into the letter field of the open page. It only types text.
//
// It never clicks, never presses a button and never submits a form: on hh.kz a click on "Откликнуться"
// can send the response at once, so the person opens the form and sends it themselves.
//
// Injected into the page by the popup (chrome.scripting.executeScript) and imported by the Node tests,
// so it is a plain script with no imports.

(function (root) {
  const LETTER = /сопроводит|cover\s*letter|мотивацион|\bletter\b/i
  const DIALOG = '[role="dialog"], [aria-modal="true"], [data-qa*="popup"], [data-qa*="response"]'

  function defaultIsVisible(el) {
    const win = el.ownerDocument.defaultView
    if (!win) return false
    const style = win.getComputedStyle(el)
    return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0
  }

  function labelText(el) {
    const doc = el.ownerDocument
    const fromLabels = el.labels ? [...el.labels].map((l) => l.textContent) : []
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
    const fromIds = ids.map((id) => (doc.getElementById(id) || {}).textContent)
    return [...fromLabels, ...fromIds].filter(Boolean).join(' ')
  }

  function describe(el) {
    return [el.getAttribute('data-qa'), el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('name'), el.id, labelText(el)]
      .filter(Boolean)
      .join(' ')
  }

  // How sure we are that this textarea is the letter field. 0 means not a candidate.
  function score(el, usable) {
    if (/letter/i.test(el.getAttribute('data-qa') || '')) return 90
    if (LETTER.test(describe(el))) return 80
    const dialog = el.closest(DIALOG)
    if (dialog && [...dialog.querySelectorAll('textarea')].filter(usable).length === 1) return 40 // the only text box in the pop-up
    return 0
  }

  function fillCoverLetter(doc, text, options = {}) {
    const isVisible = options.isVisible || defaultIsVisible
    const usable = (el) => !el.disabled && !el.readOnly && isVisible(el)
    const win = doc.defaultView

    let target = null
    const focused = doc.activeElement
    if (focused && focused.tagName === 'TEXTAREA' && usable(focused)) {
      target = focused // the person clicked into the right field: that settles any doubt
    } else {
      const ranked = [...doc.querySelectorAll('textarea')]
        .filter(usable)
        .map((el) => ({ el, points: score(el, usable) }))
        .filter((c) => c.points > 0)
      if (!ranked.length) return { status: 'not_found' }
      const best = Math.max(...ranked.map((c) => c.points))
      const top = ranked.filter((c) => c.points === best)
      if (top.length > 1) return { status: 'ambiguous', count: top.length }
      target = top[0].el
    }

    if (target.value.trim() && !options.overwrite) return { status: 'not_empty', current: target.value.trim().slice(0, 80) }

    const value = target.maxLength > 0 && text.length > target.maxLength ? text.slice(0, target.maxLength) : text
    // React (which hh uses) ignores a plain `el.value = ...`; the native setter plus an input event is what it sees.
    const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set
    target.focus()
    setter.call(target, value)
    target.dispatchEvent(new win.Event('input', { bubbles: true }))
    target.dispatchEvent(new win.Event('change', { bubbles: true }))

    if (target.scrollIntoView) target.scrollIntoView({ block: 'center' })
    const previous = target.style.outline
    target.style.outline = '2px solid #1a4fd6'
    win.setTimeout(() => {
      target.style.outline = previous
    }, 4000)

    return { status: 'filled', length: value.length, truncated: value.length < text.length }
  }

  root.__internshipFillLetter = fillCoverLetter
  if (typeof module !== 'undefined' && module.exports) module.exports = { fillCoverLetter }
})(typeof globalThis !== 'undefined' ? globalThis : this)
