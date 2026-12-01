// The letter filler on pages shaped like hh.kz's response window (placeholders are hh's own strings).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

const { fillCoverLetter } = createRequire(import.meta.url)('../fill.js')

const LETTER = 'Здравствуйте! Меня заинтересовала стажировка: я работаю с Python и SQL, собирал отчёты в Kolesa.'
const visible = { isVisible: () => true }

const HH_POPUP = `
  <button data-qa="vacancy-response-link-top">Откликнуться</button>
  <div role="dialog" data-qa="response-popup">
    <form id="response-form">
      <textarea id="letter" placeholder="Ваше сопроводительное письмо…"></textarea>
      <button type="submit" id="send">Откликнуться</button>
    </form>
  </div>`

function page(html) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url: 'https://almaty.hh.kz/vacancy/1' })
  const log = { clicks: [], submits: [], inputs: [] }
  const { document } = dom.window
  document.addEventListener('click', (e) => log.clicks.push(e.target.id || e.target.tagName), true)
  document.addEventListener('submit', (e) => log.submits.push(e.target.id), true)
  document.addEventListener('input', (e) => log.inputs.push(e.target.id), true)
  return { dom, document, log, fill: (text = LETTER, options = {}) => fillCoverLetter(document, text, { ...visible, ...options }) }
}

test('fills the letter field of the response window by its placeholder', () => {
  const p = page(HH_POPUP)
  assert.deepEqual(p.fill(), { status: 'filled', length: LETTER.length, truncated: false })
  assert.equal(p.document.getElementById('letter').value, LETTER)
  p.dom.window.close()
})

test('it only types: no click, no submit, no other field touched', () => {
  const p = page(HH_POPUP + '<input id="email" value="a@b.kz"><textarea id="other" data-qa="employer-question">Вопрос</textarea>')
  p.fill()
  assert.deepEqual(p.log.clicks, [])
  assert.deepEqual(p.log.submits, [])
  assert.equal(p.document.getElementById('email').value, 'a@b.kz')
  assert.equal(p.document.getElementById('other').value, 'Вопрос')
  assert.deepEqual(p.log.inputs, ['letter']) // one input event, on the letter field
  p.dom.window.close()
})

test('a React-style field notices the text (the native setter, not el.value =)', () => {
  const p = page(HH_POPUP)
  const el = p.document.getElementById('letter')
  const proto = Object.getOwnPropertyDescriptor(p.dom.window.HTMLTextAreaElement.prototype, 'value')
  // React tracks the last value it knows and reacts on "input" only when the DOM value differs from it.
  let tracked = ''
  let reactChanges = 0
  Object.defineProperty(el, 'value', { configurable: true, get: () => proto.get.call(el), set: (v) => { tracked = String(v); proto.set.call(el, v) } })
  el.addEventListener('input', () => {
    if (proto.get.call(el) !== tracked) {
      tracked = proto.get.call(el)
      reactChanges++
    }
  })
  p.fill()
  assert.equal(reactChanges, 1)
  assert.equal(el.value, LETTER)
  // the naive way is invisible to React, which is why it is not used
  el.value = 'typed the naive way'
  el.dispatchEvent(new p.dom.window.Event('input', { bubbles: true }))
  assert.equal(reactChanges, 1)
  p.dom.window.close()
})

test('the other letter fields hh uses: required-letter placeholder, after-response field, data-qa', () => {
  for (const field of [
    '<textarea placeholder="Для отклика на эту вакансию необходимо написать сопроводительное письмо"></textarea>',
    '<label for="x">Сопроводительное письмо</label><textarea id="x"></textarea>',
    '<textarea aria-label="Cover letter"></textarea>',
    '<textarea data-qa="vacancy-response-popup-form-letter-input"></textarea>',
  ]) {
    const p = page(`<main>${field}</main>`)
    assert.equal(p.fill().status, 'filled', field)
    p.dom.window.close()
  }
})

test('with employer questions next to it the letter field is still the one chosen', () => {
  const p = page(`<div role="dialog">
    <textarea id="q1" placeholder="Ответ на вопрос работодателя">1</textarea><textarea id="q2" placeholder="Ответ"></textarea>
    <textarea id="letter" placeholder="Ваше сопроводительное письмо…"></textarea></div>`)
  assert.equal(p.fill().status, 'filled')
  assert.equal(p.document.getElementById('letter').value, LETTER)
  assert.equal(p.document.getElementById('q2').value, '')
  p.dom.window.close()
})

test('the only text box of a pop-up is taken even without a recognisable label', () => {
  const p = page('<div role="dialog"><textarea id="only"></textarea></div>')
  assert.equal(p.fill().status, 'filled')
  assert.equal(p.document.getElementById('only').value, LETTER)
  p.dom.window.close()
})

test('nothing that looks like a letter: it says so and leaves the page alone', () => {
  const p = page('<main><textarea id="comment" placeholder="Комментарий"></textarea><textarea id="bio"></textarea></main>')
  assert.deepEqual(p.fill(), { status: 'not_found' })
  assert.equal(p.document.getElementById('comment').value, '')
  assert.deepEqual(p.log.inputs, [])
  assert.deepEqual(page('<p>no fields</p>').fill(), { status: 'not_found' })
  p.dom.window.close()
})

test('hidden, disabled and read-only fields are ignored', () => {
  const p = page('<textarea placeholder="Сопроводительное письмо" disabled></textarea><textarea placeholder="Сопроводительное письмо" readonly></textarea>')
  assert.equal(p.fill().status, 'not_found')
  const hidden = page('<textarea placeholder="Сопроводительное письмо"></textarea>')
  assert.equal(hidden.fill(LETTER, { isVisible: () => false }).status, 'not_found')
  p.dom.window.close()
  hidden.dom.window.close()
})

test('text already in the field is kept unless the person agrees to replace it', () => {
  const p = page(HH_POPUP)
  const el = p.document.getElementById('letter')
  el.value = 'Мой собственный текст, который я уже написал'
  const first = p.fill()
  assert.equal(first.status, 'not_empty')
  assert.equal(first.current.startsWith('Мой собственный'), true)
  assert.equal(el.value, 'Мой собственный текст, который я уже написал')
  assert.equal(p.fill(LETTER, { overwrite: true }).status, 'filled')
  assert.equal(el.value, LETTER)
  p.dom.window.close()
})

test('two equally likely fields: it asks instead of guessing; a field the person clicked into wins', () => {
  const p = page('<textarea id="a" placeholder="Сопроводительное письмо"></textarea><textarea id="b" aria-label="Cover letter"></textarea>')
  assert.deepEqual(p.fill(), { status: 'ambiguous', count: 2 })
  assert.equal(p.document.getElementById('a').value + p.document.getElementById('b').value, '')
  p.document.getElementById('b').focus()
  assert.equal(p.fill().status, 'filled')
  assert.equal(p.document.getElementById('b').value, LETTER)
  p.dom.window.close()
})

test('a field the person clicked into is used even if nothing marks it as a letter', () => {
  const p = page('<textarea id="x" placeholder="Расскажите о себе"></textarea><textarea id="y"></textarea>')
  p.document.getElementById('x').focus()
  assert.equal(p.fill().status, 'filled')
  assert.equal(p.document.getElementById('x').value, LETTER)
  p.dom.window.close()
})

test('a field with a length limit gets the text cut to it, and the result says so', () => {
  const p = page('<textarea placeholder="Сопроводительное письмо" maxlength="40"></textarea>')
  const result = p.fill()
  assert.deepEqual(result, { status: 'filled', length: 40, truncated: true })
  assert.equal(p.document.querySelector('textarea').value, LETTER.slice(0, 40))
  p.dom.window.close()
})
