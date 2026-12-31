import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { BACKUPS_KEPT, createBackups, renewIfRestored } from './backup.ts'
import { openDb } from './db.ts'
import { applyOps, getEpoch, serverWins } from './records.ts'
import { testServer } from './testing.ts'

const DAY = 86_400_000
const START = Date.UTC(2026, 11, 29, 3, 0, 0)

test('one copy a day is made, it holds the data, and only the newest seven are kept', (t) => {
  const { db, dir } = testServer(t)
  let now = START
  const backups = createBackups({ db, dataDir: dir, now: () => now })

  applyOps(db, [{ collection: 'lists', id: 'a', ts: '1798500000000-0000-test', fields: { name: 'Groceries', position: 'a0' } }])
  assert.equal(backups.latestAt(), null)
  assert.equal(backups.runIfDue(), 'void-2026-12-29.db')
  assert.equal(backups.runIfDue(), null, 'the same day is not copied twice')
  now += 5 * 3_600_000
  assert.equal(backups.runIfDue(), null)
  assert.ok(backups.latestAt())

  const copy = new DatabaseSync(join(dir, 'backups', 'void-2026-12-29.db'), { readOnly: true })
  const row = copy.prepare("SELECT data FROM records WHERE collection = 'lists' AND id = 'a'").get() as { data: string }
  copy.close()
  assert.equal(JSON.parse(row.data).name, 'Groceries')

  for (let day = 1; day <= 9; day++) {
    now = START + day * DAY
    assert.ok(backups.runIfDue())
  }
  const kept = backups.list()
  assert.equal(kept.length, BACKUPS_KEPT)
  assert.equal(kept[0], 'void-2027-01-01.db')
  assert.equal(kept.at(-1), 'void-2027-01-07.db')
  assert.ok(!existsSync(join(dir, 'backups', 'void-2026-12-29.db')))
  assert.deepEqual(readdirSync(join(dir, 'backups')).filter((name) => name.endsWith('.partial')), [])
})

test('a database put back from a backup gets a new epoch; an ordinary restart does not', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'void-restore-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let db = openDb(dir)
  assert.equal(renewIfRestored(db, dir), false, 'a first start')
  const epoch = getEpoch(db)
  assert.equal(createBackups({ db, dataDir: dir, now: () => START }).runIfDue(), 'void-2026-12-29.db')
  db.close()

  db = openDb(dir)
  assert.equal(renewIfRestored(db, dir), false, 'the same database, started again')
  assert.equal(getEpoch(db), epoch)
  db.close()

  for (const leftover of ['void.db-wal', 'void.db-shm']) rmSync(join(dir, leftover), { force: true })
  copyFileSync(join(dir, 'backups', 'void-2026-12-29.db'), join(dir, 'void.db'))
  db = openDb(dir)
  assert.equal(renewIfRestored(db, dir), 'put-back')
  assert.notEqual(getEpoch(db), epoch, 'devices will start over against it')
  assert.equal(serverWins(db), true, 'and take its copy: it was put back to go back')
  assert.equal(renewIfRestored(db, dir), false, 'and from then on it is the running database')
  db.close()
})

test('a backup started in an empty folder is known for one, and devices are to fill it in', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'void-restore-'))
  const home = mkdtempSync(join(tmpdir(), 'void-new-home-'))
  t.after(() => [dir, home].forEach((folder) => rmSync(folder, { recursive: true, force: true })))
  let db = openDb(dir)
  renewIfRestored(db, dir)
  const epoch = getEpoch(db)
  createBackups({ db, dataDir: dir, now: () => START }).runIfDue()
  assert.equal(renewIfRestored(db, dir), false, 'the running database does not keep the mark its backup carries')
  db.close()

  copyFileSync(join(dir, 'backups', 'void-2026-12-29.db'), join(home, 'void.db'))
  db = openDb(home)
  assert.equal(renewIfRestored(db, home), 'new-home')
  assert.notEqual(getEpoch(db), epoch)
  assert.equal(serverWins(db), false, 'what devices hold that is newer is not to be lost')
  assert.equal(renewIfRestored(db, home), false)
  db.close()
})
