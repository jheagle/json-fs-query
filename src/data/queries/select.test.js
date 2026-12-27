import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { query } from './query'
import { parser } from './parser'

const databasePath = 'select-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create tasks (_id int, title string, status string, points int null, primary key (_id), index (status));
    insert tasks values (_id = 1, title = 'Paint', status = 'done', points = 3), (_id = 2, title = 'Sand', status = 'open', points = 1),
      (_id = 3, title = 'Fill', status = 'open', points = null), (_id = 4, title = 'Paint', status = 'open', points = 5)`)
})
afterEach(setUp.afterEach)

const run = async text => (await query(text))[0]
const ids = async text => (await run(text)).map(row => row._id)

describe('select reads as read does', () => {
  test.each([
    ['SELECT * FROM tasks', 'read tasks'],
    ['select title, points AS size from tasks', 'read tasks select title, points as size'],
    ["SELECT * FROM tasks WHERE status='open' AND points>=1", "read tasks where status = 'open' and points >= 1"],
    ['SELECT _id FROM tasks ORDER BY points DESC, _id', 'read tasks select _id sort points desc, _id'],
    ['SELECT * FROM tasks LIMIT 2 OFFSET 1', 'read tasks limit 2 offset 1'],
    ['SELECT * FROM tasks LIMIT 1, 2', 'read tasks limit 2 offset 1'],
    ['SELECT * FROM tasks WHERE _id IN (1, 3)', 'read tasks where _id in [1, 3]'],
    ["SELECT * FROM tasks WHERE title IN ('Sand', 'it, and (this)')", "read tasks where title in ['Sand', 'it, and (this)']"],
    ['SELECT * FROM tasks WHERE points BETWEEN 1 AND 3 AND _id > 1', 'read tasks where points between [1, 3] and _id > 1'],
    ['SELECT * FROM tasks WHERE points NOT BETWEEN 1 AND 3', 'read tasks where not points between [1, 3]'],
    ["SELECT * FROM tasks WHERE title NOT LIKE 'P%' OR points IS NULL", "read tasks where not title like 'P%' or points is null"],
    ['SELECT * FROM tasks WHERE (_id=1 OR _id=2) AND NOT (points = 1)', 'read tasks where (_id = 1 or _id = 2) and not (points = 1)'],
    ['SELECT*FROM tasks WHERE points>-1 AND points<1e+2', 'read tasks where points > -1 and points < 1e+2']
  ])('%s', async (sql, native) => {
    const rows = await run(native)
    expect(rows.length).toBeGreaterThan(0)
    expect(await run(sql)).toEqual(rows)
  })

  test('not in with a null in the list matches nothing, as in SQL', async () => {
    expect(await ids('select * from tasks where _id not in (1, 2)')).toEqual([3, 4])
    expect(await ids('select * from tasks where _id not in (1, null)')).toEqual([])
  })

  test("a field with the record's name is named without it", async () => {
    expect(await run('SELECT tasks.title FROM tasks WHERE tasks._id = 2 ORDER BY tasks.title')).toEqual([{ title: 'Sand' }])
  })

  test('order by can use an alias', async () => {
    expect(await run('SELECT _id AS n FROM tasks ORDER BY n DESC LIMIT 1')).toEqual([{ n: 4 }])
  })

  test('it is a read, so it is allowed where only reads are', () => {
    expect(parser('SELECT * FROM tasks; read tasks').map(({ command }) => command)).toEqual(['read', 'read'])
  })
})

describe('distinct and group by', () => {
  test('group by gives one row for each group, like distinct', async () => {
    const rows = [{ status: 'done' }, { status: 'open' }]
    expect(await run('SELECT status FROM tasks GROUP BY status ORDER BY status')).toEqual(rows)
    expect(await run('SELECT DISTINCT status FROM tasks ORDER BY status')).toEqual(rows)
  })

  test('limit counts the groups, not the rows', async () => {
    // Three titles in four rows: the fourth row's is a repeat
    expect(await run('SELECT title FROM tasks GROUP BY title LIMIT 3 OFFSET 2')).toEqual([{ title: 'Fill' }])
    expect(await run('SELECT DISTINCT title FROM tasks OFFSET 3')).toEqual([])
  })

  test('several fields compare together, and null is a value of its own', async () => {
    expect(await run("SELECT title, status FROM tasks WHERE status = 'open' GROUP BY title, status ORDER BY title")).toEqual([
      { title: 'Fill', status: 'open' }, { title: 'Paint', status: 'open' }, { title: 'Sand', status: 'open' }
    ])
    expect(await run('SELECT DISTINCT points FROM tasks ORDER BY points')).toEqual([{ points: null }, { points: 1 }, { points: 3 }, { points: 5 }])
  })

  test('distinct * compares whole rows', async () => {
    expect(await run('SELECT DISTINCT * FROM tasks')).toHaveLength(4)
  })

  // MySQL's ONLY_FULL_GROUP_BY, but saying which field and what to do
  test.each([
    ['SELECT status, title FROM tasks GROUP BY status',
      'Can\'t show "title": rows with the same status can have different values in it. Add title to group by, show one value with min(title) or max(title), or leave it out of select'],
    ['SELECT status, title, points AS size FROM tasks GROUP BY status',
      'Can\'t show "title", "points": rows with the same status can have different values in them. Add title, points to group by, show one value with min(title) or max(title), or leave them out of select'],
    ['SELECT * FROM tasks GROUP BY status',
      'Can\'t show every field (*) with group by: rows with the same status can have different values in the others. Select the grouped ones: select status from tasks group by status'],
    ['SELECT status FROM tasks GROUP BY status ORDER BY points',
      'Can\'t order by "points": rows with the same status can have different values in it. Order by status, or add points to group by'],
    ['SELECT DISTINCT status FROM tasks ORDER BY points',
      'Can\'t order by "points" with distinct: rows shown once can have different values in it. Add points to select']
  ])('%s says what is wrong and how to fix it', async (sql, message) => {
    await expect(query(sql)).rejects.toThrow(`(${message})`)
  })
})

describe('what is not SQL we know says so', () => {
  test.each([
    ['SELECT UPPER(title) FROM tasks', "upper(...) isn't supported: select fields, count, sum, avg, min, max, or *"],
    ['SELECT * FROM tasks JOIN people ON tasks.owner = people._id', '"join" isn\'t supported in a select yet: use read tasks.<record> on ...'],
    ['SELECT * FROM tasks WHERE _id IN (SELECT task_id FROM notes)', "A select inside another one isn't supported"],
    ['SELECT * FROM tasks WHERE _id IN ()', '"in" needs a list of values'],
    ['SELECT * FROM tasks WHERE _id IN (1 2)', '"in" needs a list of values'],
    ['SELECT * FROM tasks WHERE _id BETWEEN 1', '"between" needs two values'],
    ['SELECT * FROM tasks AS t', 'Unexpected "AS t" after "SELECT * FROM tasks"'],
    ['SELECT title', 'select needs from and the name of a record'],
    ['SELECT FROM tasks', 'select needs the fields to show, or *'],
    ['SELECT title status FROM tasks', 'Unexpected "status" after "select title"'],
    ['SELECT * FROM tasks sort title', '"sort" isn\'t allowed in a select query (allowed: where, group by, having, order by, limit, offset)'],
    ['SELECT * FROM tasks LIMIT 1 WHERE _id = 1', '"where" can\'t come after "limit" (order: where, group by, having, order by, limit, offset)'],
    ['SELECT * FROM tasks LIMIT 1, 2 OFFSET 3', 'The offset is given twice'],
    ['SELECT title FROM tasks ORDER BY 1', 'Name the field instead of its place (1) in select'],
    ['SELECT nope FROM tasks', 'Unknown field "nope" in select: tasks has _id, title, status, points'],
    ['SELECT * FROM tasks WHERE points = NULL', 'use `points is null`'],
    ['read tasks SELECT title FROM tasks', 'Unexpected "FROM tasks" after "select title"']
  ])('%s', async (sql, message) => {
    await expect(query(sql)).rejects.toThrow(message)
  })

  test.each(['LEFT OUTER JOIN people p ON a = b', 't INNER JOIN people'])('SELECT * FROM tasks %s', async rest => {
    await expect(query(`SELECT * FROM tasks ${rest}`)).rejects.toThrow('"join" isn\'t supported in a select yet')
  })

  test('a field may be named like an SQL word', async () => {
    await query('create odd (_id int, join string, order int, primary key (_id)); insert odd values _id = 1, join = \'x\', order = 2')
    expect(await run("SELECT join, order FROM odd WHERE join = 'x' AND order IN (2) GROUP BY join, order ORDER BY order")).toEqual([{ join: 'x', order: 2 }])
  })

  test('a string that looks like SQL is only a string', async () => {
    expect(await run("SELECT * FROM tasks WHERE title = 'a JOIN b FROM c GROUP BY d'")).toEqual([])
  })
})
