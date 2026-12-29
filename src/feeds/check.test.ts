import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkSummary } from './check.ts'

test('a check of the feeds is summed up in a few words and in full', () => {
  assert.deepEqual(checkSummary({ checked: 12, added: 3, failed: 0, pending: 0 }), { short: '3 new', long: 'Checked 12 feeds: 3 new articles.', trouble: false })
  assert.deepEqual(checkSummary({ checked: 12, added: 1, failed: 2, pending: 0 }), {
    short: '1 new',
    long: 'Checked 12 feeds: 1 new article. 2 feeds could not be read.',
    trouble: false,
  })
  assert.deepEqual(checkSummary({ checked: 1, added: 0, failed: 0, pending: 0 }), { short: 'nothing new', long: 'Checked 1 feed: nothing new.', trouble: false })
  assert.deepEqual(checkSummary({ checked: 3, added: 0, failed: 0, pending: 1 }), {
    short: 'still checking',
    long: 'Checked 3 feeds: nothing new. 1 feed had not answered yet and is still being read.',
    trouble: false,
  })
  assert.deepEqual(checkSummary({ checked: 4, added: 0, failed: 4, pending: 0 }), { short: 'none answered', long: 'None of your 4 feeds could be read.', trouble: true })
  assert.deepEqual(checkSummary({ checked: 0, added: 0, failed: 0, pending: 0 }), { short: 'no feeds yet', long: 'There are no feeds to check yet.', trouble: false })
})
