import test from 'node:test'
import assert from 'node:assert/strict'
import { maskContacts } from '../src/utils/maskContacts.js'
import { parseInline, parseMarkdown } from '../src/utils/markdown.js'
import { parseFrames } from '../src/api/cvStream.js'
import { REWRITE_NOTES, TAILOR_NOTES, splitAnswer } from '../src/utils/splitAnswer.js'

test('emails, phones and handles are replaced; ordinary numbers are not', () => {
  const text = [
    'Иван Иванов, ivan.petrov+cv@mail.kz',
    'Тел: +7 777 123 45 67, 8 (777) 123-45-67, +7(777)1234567, 87771234567, +44 20 7946 0958',
    'Telegram: @ivan_dev, пишите @ivan_dev',
    'КБТУ 2021-2025, GPA 3.85, 2019 2020 2021, 12345678, ускорил отчёт на 40%',
  ].join('\n')
  assert.equal(
    maskContacts(text),
    [
      'Иван Иванов, [EMAIL]',
      'Тел: [PHONE], [PHONE], [PHONE], [PHONE], [PHONE]',
      'Telegram: [TELEGRAM], пишите [TELEGRAM]',
      'КБТУ 2021-2025, GPA 3.85, 2019 2020 2021, 12345678, ускорил отчёт на 40%',
    ].join('\n'),
  )
})

test('an email is one placeholder and does not leave a handle behind', () => {
  assert.equal(maskContacts('write to me@site.kz now'), 'write to [EMAIL] now')
  assert.equal(maskContacts(null), '')
})

test('markdown: headings, lists, bold, paragraphs and rules', () => {
  const blocks = parseMarkdown(
    ['## Слабые формулировки', '', 'Первая строка', 'вторая строка', '', '- один **важный**', '- два', '1. шаг', '2) шаг два', '---', '#### Мелко'].join('\n'),
  )
  assert.deepEqual(blocks, [
    { type: 'h', level: 2, text: 'Слабые формулировки' },
    { type: 'p', text: 'Первая строка\nвторая строка' },
    { type: 'ul', items: ['один **важный**', 'два'] },
    { type: 'ol', items: ['шаг', 'шаг два'] },
    { type: 'hr' },
    { type: 'h', level: 4, text: 'Мелко' },
  ])
  assert.deepEqual(parseInline('a **b** c'), [{ bold: false, text: 'a ' }, { bold: true, text: 'b' }, { bold: false, text: ' c' }])
})

test('markdown never produces HTML: tags stay plain text', () => {
  const [block] = parseMarkdown('<img src=x onerror=alert(1)> **ok**')
  assert.equal(block.type, 'p')
  assert.equal(block.text.includes('<img'), true) // kept as text, React escapes it when rendering
})

test('parseFrames returns complete frames and keeps the unfinished tail', () => {
  const a = parseFrames('{"t":"text","d":"При"}\n{"t":"text","d":"вет"}\n{"t":"te')
  assert.deepEqual(a.frames, [{ t: 'text', d: 'При' }, { t: 'text', d: 'вет' }])
  assert.equal(a.rest, '{"t":"te')
  const b = parseFrames(a.rest + 'xt","d":"!"}\n{"t":"done"}\n')
  assert.deepEqual(b.frames, [{ t: 'text', d: '!' }, { t: 'done' }])
  assert.equal(b.rest, '')
  assert.deepEqual(parseFrames('not json\n{"t":"done"}\n').frames, [{ t: 'done' }])
})

test('the CV part is separated from the notes at the first notes heading', () => {
  const rewrite = 'Иван Иванов\n## Опыт\n- делал отчёты\n\n## Что изменено\n- глаголы'
  // a "## Опыт" section of the CV itself must not be mistaken for the notes
  assert.deepEqual(splitAnswer(rewrite, REWRITE_NOTES), { main: 'Иван Иванов\n## Опыт\n- делал отчёты', rest: '## Что изменено\n- глаголы' })
  const tailor = 'Иван\nBackend\n\n## Лучше всего отвечает требованиям вакансии\n- Python\n## Где остаётся разрыв и как его закрыть\n- Git'
  assert.equal(splitAnswer(tailor, TAILOR_NOTES).main, 'Иван\nBackend')
  assert.ok(splitAnswer(tailor, TAILOR_NOTES).rest.startsWith('## Лучше всего'))
})

test('without a notes heading everything is the CV', () => {
  assert.deepEqual(splitAnswer('Только резюме', REWRITE_NOTES), { main: 'Только резюме', rest: '' })
  assert.deepEqual(splitAnswer('', REWRITE_NOTES), { main: '', rest: '' })
})
