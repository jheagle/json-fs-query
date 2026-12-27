import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { query } from './query'

// The differences SQL.md lists between the native forms and SQL. A test that has to change here means that file does too.
const databasePath = 'sql-differences-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)
beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create people (_id int, name string, primary key (_id));
    create tasks (_id int, title string, owner int null, points int optional, primary key (_id));
    insert people values (_id = 1, name = 'Ann'), (_id = 2, name = 'Bo');
    insert tasks values (_id = 1, title = 'Paint', owner = 1, points = 3), (_id = 2, title = 'Sand', owner = 1), (_id = 3, title = 'Oil', owner = null, points = 5)`)
})
afterEach(setUp.afterEach)

const run = async text => (await query(text)).at(-1)

test('joins: a list of matches, or a row for each', async () => {
  const nested = await run('read people.tasks on people._id = tasks.owner')
  expect(nested.map(({ name, tasks }) => [name, tasks.length])).toEqual([['Ann', 2], ['Bo', 0]])
  expect(await run('SELECT name, title FROM people JOIN tasks ON people._id = tasks.owner')).toEqual([{ name: 'Ann', title: 'Paint' }, { name: 'Ann', title: 'Sand' }])
})

test('one match: merge leaves out what it has none for and uses one of several, left join gives null and all of them', async () => {
  expect((await run('read tasks merge tasks.owner with people._id'))[2]).toEqual({ _id: 3, title: 'Oil', owner: null, points: 5 })
  expect((await run('SELECT * FROM tasks LEFT JOIN people ON tasks.owner = people._id'))[2])
    .toEqual({ _id: 3, title: 'Oil', owner: null, points: 5, 'people._id': null, 'people.name': null })
  expect(await run('read people merge people._id with tasks.owner')).toHaveLength(2)
  expect(await run('SELECT * FROM people LEFT JOIN tasks ON people._id = tasks.owner')).toHaveLength(3)
})

test('groups: with their rows, or one row each', async () => {
  expect((await run('read tasks group by owner')).map(({ value, rows }) => [value, rows.length])).toEqual([[1, 2], [null, 1]])
  expect(await run('SELECT owner FROM tasks GROUP BY owner')).toEqual([{ owner: 1 }, { owner: null }])
})

test('new fields: required, or null', async () => {
  await query('create a (_id int, note string, primary key (_id)); CREATE TABLE b (_id int, note text, PRIMARY KEY (_id))')
  await expect(query('insert a values _id = 1')).rejects.toThrow('Missing required field "note"')
  expect(await run('insert b values _id = 1')).toEqual([{ _id: 1, note: null }])
})

test('a missing field is not null', async () => {
  expect(await run('SELECT title FROM tasks WHERE points IS NULL')).toEqual([])
  expect(await run('SELECT title FROM tasks WHERE points does not exist')).toEqual([{ title: 'Sand' }])
  expect(await run('SELECT title, points FROM tasks WHERE _id = 2')).toEqual([{ title: 'Sand' }])
})

test('= cares about case and like does not', async () => {
  expect(await run("SELECT title FROM tasks WHERE title = 'sand'")).toEqual([])
  expect(await run("SELECT title FROM tasks WHERE title LIKE 'sand'")).toEqual([{ title: 'Sand' }])
})

test('update and delete return the rows', async () => {
  expect(await run('UPDATE tasks SET points = 1 WHERE _id = 2')).toEqual([{ _id: 2, title: 'Sand', owner: 1, points: 1 }])
  expect(await run('DELETE FROM people WHERE _id = 2')).toEqual([{ _id: 2, name: 'Bo' }])
})

test('each form keeps its own clause words', async () => {
  await expect(query('SELECT * FROM tasks sort title')).rejects.toThrow('"sort" isn\'t allowed in a select query')
  await expect(query('read tasks order by title')).rejects.toThrow('"order by" isn\'t allowed in a read query')
  expect(await run('read tasks where _id IN (1, 2)')).toEqual(await run('SELECT * FROM tasks WHERE _id in [1, 2]'))
})
