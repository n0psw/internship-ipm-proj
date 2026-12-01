import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

const { extractJob, cleanUrl } = createRequire(import.meta.url)('../extract.js')

const run = (fixture, url, edit = (h) => h) => {
  const html = edit(readFileSync(new URL(`./fixtures/${fixture}.html`, import.meta.url), 'utf8'))
  return extractJob(new JSDOM(html, { url }).window.document, url)
}

test('hh.kz: structured data gives company, role and city', () => {
  const job = run('hh-vacancy', 'https://almaty.hh.kz/vacancy/140006843?hhtmFrom=vacancy_search_list&query=intern')
  assert.deepEqual(job, {
    company: 'KLEESOFT KZ',
    position: 'Стажер в отдел HR',
    location: 'Алматы',
    deadline: '', // hh's default 30-day listing expiry is not a deadline
    description: 'Ищем начинающего специалиста',
    source: 'hh.ru',
    job_url: 'https://hh.kz/vacancy/140006843',
    confident: true,
  })
})

test('hh.kz: without structured data it reads the page markup', () => {
  const job = run('hh-vacancy-no-ld', 'https://hh.kz/vacancy/140006843')
  assert.equal(job.position, 'Стажер в отдел HR')
  assert.equal(job.company, 'ТОО KLEESOFT KZ')
  assert.equal(job.location, 'Алматы, Алатауский район')
  assert.equal(job.deadline, '')
  assert.equal(job.confident, true)
})

test('LinkedIn job page: reads the top card and links to the clean job URL', () => {
  const job = run('linkedin-view', 'https://www.linkedin.com/jobs/view/client-services-intern-at-visa-4454002651/?trackingId=abc')
  assert.equal(job.position, 'Client Services Intern')
  assert.equal(job.company, 'Visa')
  assert.equal(job.location, 'Almaty, Kazakhstan')
  assert.equal(job.source, 'LinkedIn')
  assert.equal(job.job_url, 'https://www.linkedin.com/jobs/view/4454002651/')
})

test('LinkedIn search page: the job in the pane is identified by currentJobId', () => {
  const job = run('linkedin-view', 'https://www.linkedin.com/jobs/search/?currentJobId=4454002651&keywords=intern')
  assert.equal(job.job_url, 'https://www.linkedin.com/jobs/view/4454002651/')
  assert.equal(job.company, 'Visa')
})

test('LinkedIn: falls back to "Role | Company | LinkedIn" and says it is a guess', () => {
  const job = run('linkedin-title-only', 'https://www.linkedin.com/jobs/view/123/')
  assert.equal(job.position, 'Backend Intern')
  assert.equal(job.company, 'Kaspi.kz')
  assert.equal(job.confident, false)
})

test('company site: finds the JobPosting inside @graph, skips broken JSON, decodes entities', () => {
  const job = run('company-graph', 'https://kaspi.kz/careers/backend-intern?utm_source=telegram&id=5#apply')
  assert.equal(job.position, 'Backend Intern & Mentor')
  assert.equal(job.company, 'Kaspi.kz')
  assert.equal(job.location, 'Remote')
  assert.equal(job.deadline, '2027-02-01')
  assert.equal(job.source, 'Company website')
  assert.equal(job.job_url, 'https://kaspi.kz/careers/backend-intern?id=5')
})

test('page without structured data: guesses from the title and the domain, not confident', () => {
  const job = run('plain', 'https://www.example-corp.kz/jobs/42')
  assert.equal(job.position, 'Стажировка Backend')
  assert.equal(job.company, 'Example-corp')
  assert.equal(job.confident, false)
})

test('an empty page returns empty fields instead of throwing', () => {
  const job = run('empty', 'https://example.kz/')
  assert.equal(job.position, '')
  assert.equal(job.confident, false)
  assert.equal(job.job_url, 'https://example.kz/')
})

test('Telegram links are labelled as Telegram', () => {
  assert.equal(run('empty', 'https://t.me/internships_kz/123').source, 'Telegram')
})

test('cleanUrl leaves a non-URL alone', () => {
  assert.equal(cleanUrl('not a url'), 'not a url')
})

test('hh.kz: an employer-chosen closing date (not the default 30 days) is kept as the deadline', () => {
  const job = run('hh-vacancy', 'https://hh.kz/vacancy/140006843', (h) => h.replace('2026-12-31T09:46', '2026-12-15T09:46'))
  assert.equal(job.deadline, '2026-12-15')
})

test('hh.kz: "муниципальное образование Город X" is shortened to the city', () => {
  const job = run('hh-vacancy', 'https://hh.kz/vacancy/140006843', (h) => h.replace('"Алматы"', '"муниципальное образование Город Новомосковск"'))
  assert.equal(job.location, 'Новомосковск')
})

test('hh.kz and LinkedIn pages that are not one vacancy are reported as such', () => {
  for (const url of [
    'https://hh.kz/search/vacancy?text=intern',
    'https://almaty.hh.kz/employer/11336720',
    'https://hh.kz/',
    'https://www.linkedin.com/feed/',
    'https://www.linkedin.com/jobs/search/?keywords=intern',
  ]) {
    assert.equal(run('hh-vacancy', url).notVacancy, true, url)
  }
})

// The description sits inside a JSON string in a <script>, so "</" must be written as "<\\/" there.
const ldDescription = (html) => (page) =>
  page.replace('"<p>Ищем начинающего специалиста</p>"', JSON.stringify(html).replace(/<\//g, '<\\/'))

test('the vacancy text is read as plain text with line breaks, from structured data', () => {
  const html = '<p>Ищем <b>стажёра</b> в HR.</p><ul><li>Python</li><li>SQL&nbsp;и Git</li></ul><br>Пишите!<script>alert(1)</script>'
  const job = run('hh-vacancy', 'https://hh.kz/vacancy/140006843', ldDescription(html))
  assert.equal(job.description, 'Ищем стажёра в HR.\n- Python\n- SQL и Git\nПишите!')
})

test('without structured data hh.kz description comes from the page markup', () => {
  const job = run('hh-vacancy-no-ld', 'https://hh.kz/vacancy/1', (h) =>
    h.replace('</body>', '<div data-qa="vacancy-description"><p>Задачи:</p><ul><li>отчёты</li><li>тесты</li></ul></div></body>'),
  )
  assert.equal(job.description, 'Задачи:\n- отчёты\n- тесты')
})

test('the description is capped and never runs the page markup', () => {
  const long = '<p>' + 'слово '.repeat(5000) + '</p>'
  const job = run('hh-vacancy', 'https://hh.kz/vacancy/140006843', ldDescription(long + '<img src=x onerror=globalThis.pwned=1>'))
  assert.ok(job.description.length <= 8000 && job.description.length > 7000)
  assert.equal(globalThis.pwned, undefined)
})

test('a page without a description gives an empty one', () => {
  assert.equal(run('plain', 'https://example.kz/jobs/1').description, '')
})
