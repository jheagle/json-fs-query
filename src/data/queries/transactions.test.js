import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { query } from './query'
import { parser } from './parser'
import { transactionSteps } from './transactions'
import fs from 'fs'

const databasePath = 'transactions-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(setUp.beforeEach)

afterEach(setUp.afterEach)

const createTables = () => query(`create accounts (_id string, owner string, balance int, primary key (_id), unique (owner));
  create transfers (_id string, account_id string, amount int, primary key (_id), foreign key (account_id) references accounts (_id));
  insert accounts values (_id = 'a', owner = 'Ann', balance = 10), (_id = 'b', owner = 'Bo', balance = 0)`)

/** Every file of the database with its text, to compare the whole database before and after. */
const snapshot = () => Object.fromEntries(fs.readdirSync(databasePath, { recursive: true })
  .map(name => `${databasePath}${name}`)
  .filter(location => fs.statSync(location).isFile())
  .sort()
  .map(location => [location, fs.readFileSync(location, 'utf8')]))

const move = `update accounts set balance = 5 where _id = 'a';
  update accounts set balance = 5 where _id = 'b';
  insert transfers values _id = 't1', account_id = 'b', amount = 5;`

describe('begin, commit and rollback', () => {
  test('commit keeps every change, with one result per query', async () => {
    await createTables()
    const results = await query(`begin; ${move} commit; read accounts sort _id`)
    expect(results).toHaveLength(6)
    expect(results[0]).toBeNull()
    expect(results[4]).toBeNull()
    expect(results[5].map(row => row.balance)).toEqual([5, 5])
    expect((await query('read transfers'))[0]).toHaveLength(1)
  })

  test('a failing query undoes the ones before it, across records', async () => {
    await createTables()
    const before = snapshot()
    await expect(query(`begin; ${move} insert transfers values _id = 't2', account_id = 'nope', amount = 1; commit`))
      .rejects.toThrow('Foreign key "account_id"')
    expect(snapshot()).toEqual(before)
  })

  test('rollback undoes the changes, and the queries after it still run', async () => {
    await createTables()
    const before = snapshot()
    const results = await query(`begin; ${move} read transfers; rollback; read transfers; read accounts sort _id`)
    expect(results[4]).toHaveLength(1)
    expect(results[6]).toEqual([])
    expect(results[7].map(row => row.balance)).toEqual([10, 0])
    expect(snapshot()).toEqual(before)
  })

  test('a failed transaction leaves the next call working', async () => {
    await createTables()
    await expect(query("begin; insert accounts values _id = 'a', owner = 'Cy', balance = 1; commit")).rejects.toThrow('Duplicate')
    await query("insert accounts values _id = 'c', owner = 'Cy', balance = 1")
    expect((await query('read accounts'))[0]).toHaveLength(3)
  })

  test('work before begin and in an earlier transaction stays when a later one fails', async () => {
    await createTables()
    await expect(query(`insert accounts values _id = 'c', owner = 'Cy', balance = 1;
      begin; insert accounts values _id = 'd', owner = 'Di', balance = 1; commit;
      begin; insert accounts values _id = 'e', owner = 'Ed', balance = 1; insert accounts values _id = 'f', owner = 'Ed', balance = 1; commit`))
      .rejects.toThrow('Duplicate')
    expect((await query('read accounts sort _id'))[0].map(row => row._id)).toEqual(['a', 'b', 'c', 'd'])
  })

  test('creating, altering and dropping records can be undone too', async () => {
    await createTables()
    const before = snapshot()
    await query(`begin; drop transfers; alter accounts add note string default 'x';
      create notes (_id string, primary key (_id)); insert notes values _id = 'n1'; rollback`)
    expect(snapshot()).toEqual(before)
    expect((await query('show records'))[0]).toEqual(['accounts', 'transfers'])
  })

  test('calls made at the same time never see or join an open transaction', async () => {
    await createTables()
    const [, during] = await Promise.all([
      query(`begin; ${move} rollback`),
      query('read transfers'),
      query("insert accounts values _id = 'c', owner = 'Cy', balance = 1")
    ])
    expect(during).toEqual([[]])
    expect((await query('read accounts'))[0]).toHaveLength(3)
  })

  test('rows are written before anything that lists them, and the list of records last', async () => {
    const rename = jest.spyOn(require('fs/promises'), 'rename')
    let written
    try {
      await query(`begin; create notes (_id string, text string, primary key (_id));
        insert notes values _id = 'n1', text = 'a'; update notes set text = 'b' where _id = 'n1'; commit`)
      written = rename.mock.calls.map(([, location]) => String(location).replace(databasePath, '')).filter(path => path !== '__journal')
    } finally {
      rename.mockRestore()
    }
    expect(written[0]).toMatch(/^notes\//)
    expect(written.slice(1, -1).sort()).toEqual(['__indexes/notes/pk__id.json', 'notes.json'])
    expect(written[written.length - 1]).toBe('__RECORDS.json')
  })
})

describe('the statements', () => {
  test.each([
    ['begin', 'begin'], ['BEGIN transaction', 'begin'], ['begin work', 'begin'], ['start  transaction', 'begin']
  ])('%s starts one', (statement, command) => {
    expect(parser(`${statement}; commit`)[0].command).toBe(command)
  })

  test.each([
    ['commit work', 'commit'], ['commit transaction', 'commit'], ['rollback', 'rollback'], ['ROLLBACK WORK', 'rollback']
  ])('%s ends one', (statement, command) => {
    expect(parser(`begin; ${statement}`)[1].command).toBe(command)
  })

  test.each([
    ['begin; read accounts', '"begin" has no "commit" or "rollback" after it in the same call'],
    ['commit', '"commit" has no "begin" before it'],
    ['begin; commit; rollback', '"rollback" has no "begin" before it'],
    ['begin; begin; commit', 'already open'],
    ['begin; use other; commit', '"use" can\'t run inside a transaction'],
    ['begin; create database other; commit', '"create database" can\'t run inside a transaction'],
    ['begin; drop database other; commit', '"drop database" can\'t run inside a transaction'],
    ['begin read accounts', 'Missing ; before: read accounts'],
    ['begin now; commit', 'Unexpected "now" after "begin"'],
    ['start; commit', 'Expected: start transaction']
  ])('%s is an error', (statement, message) => {
    expect(() => transactionSteps(parser(statement))).toThrow(message)
  })

  test('nothing runs when the transaction is never ended', async () => {
    await createTables()
    const before = snapshot()
    await expect(query("insert accounts values _id = 'c', owner = 'Cy', balance = 1; begin; delete accounts")).rejects.toThrow('"begin" has no')
    expect(snapshot()).toEqual(before)
  })

  test('the words are still names where a name goes', async () => {
    await query("create begin (_id string, commit int, primary key (_id)); insert begin values _id = 'x', commit = 1")
    expect((await query('read begin select commit where commit = 1'))[0]).toEqual([{ commit: 1 }])
  })
})
