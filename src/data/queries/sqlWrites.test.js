import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { query } from './query'
import { parser } from './parser'

const databasePath = 'sql-writes-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create tasks (_id int, title string, status string default 'open', points int optional null, tags array optional null, primary key (_id));
    insert tasks values (_id = 1, title = 'Paint', status = 'done', points = 3), (_id = 2, title = 'Sand', points = 1), (_id = 3, title = 'Fill', points = null)`)
})
afterEach(setUp.afterEach)

const run = async text => (await query(text))[0]
const ids = async (where = '') => (await run(`select _id from tasks ${where} order by _id`)).map(({ _id }) => _id)

describe('the SQL form parses as the native one', () => {
  test.each([
    ["INSERT INTO tasks (title, points) VALUES ('a', 1)", "insert tasks values title = 'a', points = 1"],
    ["insert into tasks(title,points)values('a',-1.5),( 'b' , null )", "insert tasks values (title = 'a', points = -1.5), (title = 'b', points = null)"],
    ["INSERT INTO tasks SET title = 'a', points=1", "insert tasks values title = 'a', points = 1"],
    ["INSERT INTO tasks (title, tags) VALUES ('x), (y', ['a', 'b']), ('values', {\"k\": true})", "insert tasks values (title = 'x), (y', tags = ['a', 'b']), (title = 'values', tags = {\"k\": true})"],
    ['INSERT INTO tasks (a, b) VALUES (true, 0.12345678901234567891), (FALSE, 1)', 'insert tasks values (a = true, b = 0.12345678901234567891), (a = false, b = 1)'],
    ["DELETE FROM tasks WHERE title = 'a'", "delete tasks where title = 'a'"],
    ['delete from tasks', 'delete tasks'],
    ['UPDATE tasks SET points = 2 WHERE _id IN (1, 3) AND points NOT BETWEEN 5 AND 9', 'update tasks set points = 2 where _id in [1, 3] and not points between [5, 9]'],
    ['DELETE FROM tasks WHERE _id NOT IN (1)', 'delete tasks where not _id in [1]'],
    ['read tasks where _id in (1, 2) sort _id', 'read tasks where _id in [1, 2] sort _id']
  ])('%s', (sql, native) => {
    expect(parser(sql)).toEqual(parser(native))
  })

  test('records named into and from still work in the native form', () => {
    expect(parser('insert into values a = 1')).toMatchObject([{ command: 'insert', entity: 'into', insertValues: [{ a: 1 }] }])
    expect(parser('insert into values (a = 1), (a = 2)')).toMatchObject([{ entity: 'into', insertValues: [{ a: 1 }, { a: 2 }] }])
    expect(parser('delete from where a = 1')).toMatchObject([{ command: 'delete', entity: 'from' }])
    expect(parser('delete from')).toMatchObject([{ command: 'delete', entity: 'from' }])
    expect(parser('insert into values (a) values (1)')).toMatchObject([{ entity: 'values', insertValues: [{ a: 1 }] }])
  })

  test('a field named like, after "and not", is still a field', () => {
    expect(parser('delete t where a = 1 and not like = 2')).toEqual(parser('delete t where a = 1 and (not like = 2)'))
  })
})

describe('writing with SQL', () => {
  test('insert into adds the rows in order; default and left-out fields get their defaults', async () => {
    const rows = await run("INSERT INTO tasks (_id, title, status) VALUES (4, 'a', DEFAULT), (5, 'it''s \"b\"', 'done')")
    expect(rows).toMatchObject([{ _id: 4, title: 'a', status: 'open' }, { _id: 5, title: 'it\'s "b"', status: 'done' }])
    expect(await ids()).toEqual([1, 2, 3, 4, 5])
    await query('create notes (_id string auto, text string, primary key (_id))')
    expect(await run("INSERT INTO notes (_id, text) VALUES (DEFAULT, 'a')")).toEqual([{ _id: expect.stringMatching(/^[0-9a-f-]{36}$/), text: 'a' }])
  })

  test('is all or nothing, as insert is', async () => {
    await expect(query("INSERT INTO tasks (_id, title) VALUES (10, 'a'), (1, 'b')")).rejects.toThrow()
    expect(await ids()).toEqual([1, 2, 3])
  })

  test('update and delete change only the rows that match', async () => {
    await query('UPDATE tasks SET points = 9 WHERE _id IN (2, 3)')
    expect(await ids('where points = 9')).toEqual([2, 3])
    await query("DELETE FROM tasks WHERE points BETWEEN 5 AND 9 AND title NOT LIKE 'F%'")
    expect(await ids()).toEqual([1, 3])
  })

  test('works inside a transaction', async () => {
    await query("BEGIN; INSERT INTO tasks (_id, title) VALUES (9, 'a'); DELETE FROM tasks WHERE _id = 1; ROLLBACK")
    expect(await ids()).toEqual([1, 2, 3])
  })
})

describe('a quote written twice, inside a string', () => {
  test.each([
    ["'it''s'", "it's"], ["''''", "'"], ["''", ''], ['"say ""hi"""', 'say "hi"'], ["'a\"\"b'", 'a""b'], ["'a;''; b'", "a;'; b"], ["'\\''''", "''"]
  ])('%s', (written, value) => {
    expect(parser(`insert t values a = ${written}, b = 1`)).toMatchObject([{ insertValues: [{ a: value, b: 1 }] }])
  })

  test('a string that ends on one is still open', () => {
    expect(() => parser("read t where a = 'it''")).toThrow('Unclosed string')
  })
})

describe('what is wrong, and how to fix it', () => {
  test.each([
    ["INSERT INTO tasks VALUES (1, 'a')", 'insert into needs the names of the fields before values: insert into tasks (a, b) values (1, 2)'],
    ['INSERT INTO tasks (title)', 'insert into needs values: insert into tasks (a, b) values (1, 2)'],
    ["INSERT INTO tasks (title, points) VALUES ('a', 1), ('b')", 'Row 2 has 1 value for 2 fields (title, points)'],
    ["INSERT INTO tasks (title) VALUES ('a', 1)", 'Row 1 has 2 values for 1 field (title)'],
    ['INSERT INTO tasks (title, title) VALUES (1, 2)', '"title" is given twice in the list of fields'],
    ['INSERT INTO tasks (title,) VALUES (1)', "The brackets after the record's name need its fields"],
    ['INSERT INTO tasks (title) VALUES (now())', 'Row 1 needs a value for each field (text in quotes, a number, true, false, null, default, an array or an object), not "now("'],
    ["INSERT INTO tasks (title, points) VALUES ('a', 1 + 2)", 'not "1 + 2"'],
    ['INSERT INTO tasks (title) VALUES ()', 'Row 1 needs a value for each field'],
    ["INSERT INTO tasks (title) VALUES 'a'", "Missing a row of values in brackets after values: 'a'"],
    ["INSERT INTO tasks (title) VALUES ('a') ('b')", 'Unexpected "(\'b\')" after "values (\'a\')"'],
    ["INSERT INTO tasks (title) VALUES ('a'),", 'Unexpected "," after'],
    ["INSERT INTO tasks (title) SET title = 'a'", 'set names the fields itself'],
    ['INSERT INTO tasks (title) SELECT title FROM tasks', '"select" isn\'t allowed in an insert query (allowed: values, set)'],
    ["INSERT INTO tasks (nope) VALUES ('a')", 'Unknown field "nope"'],
    ["INSERT INTO nope (title) VALUES ('a')", 'Record "nope" doesn\'t exist'],
    ['DELETE FROM tasks LIMIT 1', '"limit" isn\'t allowed in a delete query (allowed: where)'],
    ['UPDATE tasks SET points = 1 WHERE _id IN (SELECT _id FROM tasks)', "A select inside another one isn't supported"]
  ])('%s', async (sql, message) => {
    await expect(query(sql)).rejects.toThrow(message)
    expect(await ids()).toEqual([1, 2, 3])
  })
})
