import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { detailMessage, jobUrlKey, localDatePlus } from '../lib.js'

// The same cases the backend runs against job_urls.py (backend/tests/test_job_lookup.py).
const cases = JSON.parse(readFileSync(new URL('../../backend/tests/job_url_cases.json', import.meta.url), 'utf8'))

test('jobUrlKey gives the same key as the backend for every shared case', () => {
  assert.ok(cases.length >= 25)
  const wrong = cases.filter((c) => jobUrlKey(c.url) !== c.key).map((c) => `${c.url}\n   want ${c.key}\n   got  ${jobUrlKey(c.url)}`)
  assert.deepEqual(wrong, [])
})

test('jobUrlKey does not throw on garbage', () => {
  assert.equal(jobUrlKey('http://[bad'), 'http://[bad')
  assert.equal(jobUrlKey(''), '')
  assert.equal(jobUrlKey(null), '')
})

test('localDatePlus counts calendar days across month and year ends', () => {
  const day = (iso) => new Date(`${iso}T12:00:00`)
  assert.equal(localDatePlus(7, day('2026-12-01')), '2026-12-08')
  assert.equal(localDatePlus(7, day('2026-12-28')), '2027-01-04')
  assert.equal(localDatePlus(7, day('2028-02-25')), '2028-03-03') // leap year
})

test('detailMessage reads FastAPI strings and validation lists', () => {
  assert.equal(detailMessage('Already in your tracker'), 'Already in your tracker')
  assert.equal(detailMessage([{ loc: ['body', 'job_url'], msg: 'Value error, Job URL must be valid' }]), 'job url: Job URL must be valid')
  assert.equal(detailMessage(undefined), '')
})
