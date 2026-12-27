import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { setUp } from 'test-filesystem'
import { checkPacked, describe as describeRecord, packDatabase, query } from '../../index'
import { configure } from '../utilities/config'

const files = require('fs/promises')
const databasePath = 'journal-database/'
const journalPath = `${databasePath}__journal`
const lockPath = `${databasePath}__lock`
setUp.setDefaults(databasePath)

beforeEach(async () => {
  configure({ databasePath, lockTimeout: 300, journal: true })
  await setUp.beforeEach()
  await query(`create kinds (_id string, name string, primary key (_id));
    create items (_id string, kind string, code string, primary key (_id), unique (code), index (kind), foreign key (kind) references kinds (_id));
    insert kinds values _id = 'k1', name = 'One';
    insert items values (_id = 'a', kind = 'k1', code = 'x'), (_id = 'b', kind = 'k1', code = 'y')`)
})
afterEach(async () => {
  jest.restoreAllMocks()
  configure({ databasePath, journal: true })
  await setUp.afterEach()
})

/** Every file with its text, and every folder. */
const snapshot = () => Object.fromEntries(readdirSync(databasePath, { recursive: true }).map(String).sort()
  .map(name => [name, statSync(`${databasePath}${name}`).isFile() ? readFileSync(`${databasePath}${name}`, 'utf8') : 'folder']))

const copy = state => {
  rmSync(databasePath, { recursive: true, force: true })
  mkdirSync(databasePath)
  Object.entries(state).forEach(([name, text]) => text === 'folder' ? mkdirSync(`${databasePath}${name}`) : writeFileSync(`${databasePath}${name}`, text))
}

/** Run a query with the storage stopping at its `stop`th change, as when the program is killed there. */
const cutOff = async (text, stop) => {
  let changes = 0
  const stopped = () => { changes++; return changes >= stop }
  for (const name of ['rename', 'mkdir', 'rm']) {
    const original = files[name]
    jest.spyOn(files, name).mockImplementation((...args) => {
      const location = String(args[0])
      const isOther = location.includes('__lock') || (name === 'mkdir' && !location.startsWith(databasePath)) || (name === 'rm' && location.endsWith('.tmp'))
      return !isOther && stopped() ? Promise.reject(new Error('stopped here')) : original(...args)
    })
  }
  const error = await query(text).then(() => null, ({ message }) => message)
  jest.restoreAllMocks()
  return error
}

describe('a change that is cut off', () => {
  test.each([
    ['an insert of several rows', "insert items values (_id = 'c', kind = 'k1', code = 'z'), (_id = 'd', kind = 'k1', code = 'w')"],
    ['an update', "update items set code = 'new' where _id = 'a'"],
    ['a delete', "delete items where _id = 'a'"],
    ['a create', 'create more (_id int, primary key (_id))'],
    ['a drop', 'drop items'],
    ['a transaction', "begin; insert kinds values _id = 'k2', name = 'Two'; update items set kind = 'k2'; delete items where _id = 'b'; commit"]
  ])('%s is there whole or not at all, wherever it stops', async (_, text) => {
    const before = snapshot()
    await query(text)
    const after = snapshot()
    expect(after).not.toEqual(before)
    let stop = 1
    let finished = 0
    for (; ; stop++) {
      copy(before)
      const error = await cutOff(text, stop)
      if (error === null) break
      const saved = existsSync(journalPath)
      expect(error).toContain('stopped here')
      expect(error.includes('the next call on this database finishes it')).toBe(saved)
      // The next call only reads
      await query('show records')
      expect(snapshot()).toEqual(saved ? after : before)
      finished += saved ? 1 : 0
    }
    expect(finished).toBeGreaterThan(1)
    expect(snapshot()).toEqual(after)
  })

  test('is finished before the next write too, which then builds on it', async () => {
    await cutOff("insert items values _id = 'c', kind = 'k1', code = 'z'", 3)
    expect(existsSync(journalPath)).toBe(true)
    await expect(query("insert items values _id = 'd', kind = 'k1', code = 'z'")).rejects.toThrow('Duplicate value for unique key "code"')
    await query("insert items values _id = 'd', kind = 'k1', code = 'v'")
    expect((await query("read items where kind = 'k1'"))[0]).toHaveLength(4)
  })

  test.each([['describe()', () => describeRecord('items')], ['checkPacked()', () => checkPacked()]])('is finished by %s', async (_, call) => {
    await packDatabase()
    await cutOff("insert items values _id = 'c', kind = 'k1', code = 'z'", 3)
    await call()
    expect(existsSync(journalPath)).toBe(false)
  })
})

describe('a read while another program is saving', () => {
  const lockOfOther = () => writeFileSync(lockPath, JSON.stringify({ id: 'other', pid: process.ppid, host: hostname(), taken: Date.now() }))

  test('waits until it is done, not until it lets go of its lock', async () => {
    writeFileSync(journalPath, JSON.stringify({ files: [], madeFolders: [], removedFolders: [] }))
    lockOfOther()
    setTimeout(() => rmSync(journalPath), 80)
    const started = performance.now()
    expect((await query('read items'))[0]).toHaveLength(2)
    expect(performance.now() - started).toBeGreaterThan(70)
    expect(existsSync(lockPath)).toBe(true)
  })

  test('does not wait when it is not saving right now', async () => {
    lockOfOther()
    expect((await query('read items'))[0]).toHaveLength(2)
  })
})

test('a folder nobody can write to is read as it is', async () => {
  writeFileSync(journalPath, JSON.stringify({ files: [['items/a.json', 'x']], madeFolders: [], removedFolders: [] }))
  chmodSync(databasePath, 0o555)
  try {
    expect((await query('read items'))[0]).toHaveLength(2)
  } finally {
    chmodSync(databasePath, 0o755)
  }
})

test('a journal that cannot be read is an error that says what to do, and stays', async () => {
  writeFileSync(journalPath, '{"files": [')
  await expect(query('read items')).rejects.toThrow("journal-database/__journal holds a change that was cut off, and can't be read")
  await expect(query("delete items where _id = 'a'")).rejects.toThrow('then delete that file')
  expect(existsSync(journalPath)).toBe(true)
  expect(existsSync(lockPath)).toBe(false)
})

test('a change to one file, one that changes nothing, and journal: false write no journal', async () => {
  const rename = jest.spyOn(files, 'rename')
  const journals = () => rename.mock.calls.filter(([, location]) => location === journalPath).length
  await query("update kinds set name = 'Uno' where _id = 'k1'")
  await query("delete items where _id = 'nobody'")
  expect(journals()).toBe(0)
  await query("insert items values _id = 'c', kind = 'k1', code = 'z'")
  expect(journals()).toBe(1)
  configure({ journal: false })
  await query("insert items values _id = 'd', kind = 'k1', code = 'w'")
  expect(journals()).toBe(1)
})
