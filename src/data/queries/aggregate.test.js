import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { query } from './query'
import { parser } from './parser'

const databasePath = 'aggregate-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create tasks (_id int, title string, status string optional, points int null, primary key (_id), index (status));
    insert tasks values (_id = 1, title = 'Paint', status = 'done', points = 3), (_id = 2, title = 'Sand', status = 'open', points = 1),
      (_id = 3, title = 'Fill', status = 'open', points = null), (_id = 4, title = 'Paint', status = 'open', points = 5)`)
})
afterEach(setUp.afterEach)

const run = async text => (await query(text)).at(-1)

describe('without group by, one row for every row together', () => {
  test('each function, leaving null out', async () => {
    expect(await run('SELECT COUNT(*) AS n, COUNT(points) AS known, SUM(points) AS total, AVG(points) AS mean, MIN(points) AS low, MAX(points) AS high FROM tasks'))
      .toEqual([{ n: 4, known: 3, total: 9, mean: 3, low: 1, high: 5 }])
  })

  test('without an alias, the value is named as written', async () => {
    expect(await run('SELECT COUNT(*), max( points ) FROM tasks')).toEqual([{ 'COUNT(*)': 4, 'max( points )': 5 }])
  })

  test.each([
    ['COUNT(DISTINCT title)', 3], ['count(1)', 4], ['COUNT (tasks.points)', 3], ['SUM(DISTINCT points)', 9]
  ])('%s', async (call, value) => {
    expect(Object.values((await run(`SELECT ${call} FROM tasks`))[0])).toEqual([value])
  })

  test('no rows: count is 0, the others null, still in one row', async () => {
    expect(await run('SELECT COUNT(*) AS n, COUNT(points) AS known, SUM(points) AS total, AVG(points) AS mean, MIN(points) AS low FROM tasks WHERE _id > 9'))
      .toEqual([{ n: 0, known: 0, total: null, mean: null, low: null }])
  })

  test('counts only what where picks, through an index too', async () => {
    expect(await run("SELECT COUNT(*) AS n FROM tasks WHERE status = 'open'")).toEqual([{ n: 3 }])
    expect(await run("SELECT COUNT(*) AS n FROM tasks WHERE title = 'Paint'")).toEqual([{ n: 2 }])
  })

  test('limit is about the one row, not the rows counted', async () => {
    expect(await run('SELECT COUNT(*) AS n FROM tasks LIMIT 1')).toEqual([{ n: 4 }])
    expect(await run('SELECT COUNT(*) AS n FROM tasks LIMIT 0')).toEqual([])
  })

  test('having can leave the one row out', async () => {
    expect(await run('SELECT COUNT(*) AS n FROM tasks HAVING COUNT(*) > 4')).toEqual([])
    expect(await run('SELECT COUNT(*) AS n FROM tasks HAVING n = 4')).toEqual([{ n: 4 }])
  })
})

describe('with group by, one row for each group', () => {
  test('the group and its values, in the order the groups first appear', async () => {
    expect(await run('SELECT status, COUNT(*) AS n, SUM(points) AS total FROM tasks GROUP BY status'))
      .toEqual([{ status: 'done', n: 1, total: 3 }, { status: 'open', n: 3, total: 6 }])
  })

  test('the grouped field can be left out, or shown under another name', async () => {
    expect(await run('SELECT COUNT(*) AS n FROM tasks GROUP BY status')).toEqual([{ n: 1 }, { n: 3 }])
    expect(await run('SELECT status AS state, COUNT(*) AS n FROM tasks GROUP BY state')).toEqual([{ state: 'done', n: 1 }, { state: 'open', n: 3 }])
  })

  test('several fields', async () => {
    expect(await run('SELECT title, status, COUNT(*) AS n FROM tasks GROUP BY title, status ORDER BY title, status'))
      .toEqual([{ title: 'Fill', status: 'open', n: 1 }, { title: 'Paint', status: 'done', n: 1 }, { title: 'Paint', status: 'open', n: 1 }, { title: 'Sand', status: 'open', n: 1 }])
  })

  test('a group with only nulls counts 0 and sums to null', async () => {
    expect(await run('SELECT title, COUNT(points) AS known, SUM(points) AS total FROM tasks WHERE _id = 3 GROUP BY title')).toEqual([{ title: 'Fill', known: 0, total: null }])
  })

  test('no rows, no groups', async () => {
    expect(await run('SELECT status, COUNT(*) FROM tasks WHERE _id > 9 GROUP BY status')).toEqual([])
  })

  test('rows without the field are a group of their own', async () => {
    await query("insert tasks values _id = 5, title = 'Oil', points = 2")
    expect((await run('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status')).map(({ status, n }) => [status, n])).toEqual([['done', 1], ['open', 3], [undefined, 1]])
  })

  test('order by a call, its alias, and one that is not shown', async () => {
    const shown = async order => (await run(`SELECT title, COUNT(*) AS n FROM tasks GROUP BY title ORDER BY ${order}`)).map(({ title }) => title)
    expect(await shown('COUNT(*) DESC, title')).toEqual(['Paint', 'Fill', 'Sand'])
    expect(await shown('n desc, title desc')).toEqual(['Paint', 'Sand', 'Fill'])
    expect(await shown('SUM(points) DESC')).toEqual(['Paint', 'Sand', 'Fill'])
  })

  test('numbers order as numbers: 10 after 9', async () => {
    await query(`insert tasks values ${Array.from({ length: 10 }, (_, i) => `(_id = ${10 + i}, title = 'Ten', points = null)`).join(', ')}, ${Array.from({ length: 9 }, (_, i) => `(_id = ${30 + i}, title = 'Nine', points = null)`).join(', ')}`)
    expect(await run('SELECT title, COUNT(*) AS n FROM tasks GROUP BY title ORDER BY n DESC LIMIT 2')).toEqual([{ title: 'Ten', n: 10 }, { title: 'Nine', n: 9 }])
  })

  test('limit counts the groups', async () => {
    expect(await run('SELECT title, COUNT(*) AS n FROM tasks GROUP BY title ORDER BY title LIMIT 1 OFFSET 1')).toEqual([{ title: 'Paint', n: 2 }])
  })

  test('having picks groups by a call, an alias or the grouped field, after where picked rows', async () => {
    expect(await run('SELECT title, COUNT(*) AS n FROM tasks GROUP BY title HAVING COUNT(*) > 1')).toEqual([{ title: 'Paint', n: 2 }])
    expect(await run('SELECT title, COUNT(*) AS n FROM tasks GROUP BY title HAVING n>1 AND SUM(points) BETWEEN 8 AND 9')).toEqual([{ title: 'Paint', n: 2 }])
    expect(await run("SELECT title FROM tasks GROUP BY title HAVING title IN ('Sand', 'Fill') OR COUNT(*) = 2 ORDER BY title")).toEqual([{ title: 'Fill' }, { title: 'Paint' }, { title: 'Sand' }])
    expect(await run('SELECT title FROM tasks WHERE points > 3 GROUP BY title HAVING COUNT(*) = 1')).toEqual([{ title: 'Paint' }])
    expect(await run('SELECT title FROM tasks GROUP BY title HAVING SUM(points) IS NULL')).toEqual([{ title: 'Fill' }])
  })

  test('distinct on the values', async () => {
    expect(await run('SELECT DISTINCT COUNT(*) AS n FROM tasks GROUP BY title ORDER BY n')).toEqual([{ n: 1 }, { n: 2 }])
  })
})

describe('by the field\'s type', () => {
  beforeEach(async () => {
    await query(`create sales (_id int, price decimal(10, 2), views bigint, paid boolean, size enum('small', 'large'), day date, weight number, tags array, primary key (_id));
      insert sales values (_id = 1, price = 0.10, views = 9007199254740993, paid = true, size = 'large', day = '2024-06-10', weight = 1.5, tags = ['a']),
        (_id = 2, price = 0.20, views = 9007199254740993, paid = false, size = 'small', day = '2024-06-09', weight = 2, tags = ['a']),
        (_id = 3, price = -9.05, views = 1, paid = true, size = 'large', day = '2024-06-08', weight = 4, tags = ['b'])`)
  })

  test('decimals add up exactly, and an average has four more decimals', async () => {
    expect(await run('SELECT SUM(price) AS total, AVG(price) AS mean, MIN(price) AS low, MAX(price) AS high FROM sales'))
      .toEqual([{ total: '-8.75', mean: '-2.916667', low: '-9.05', high: '0.20' }])
    expect(await run('SELECT SUM(price) AS total FROM sales WHERE _id < 3')).toEqual([{ total: '0.30' }])
  })

  test('a bigint sum keeps every digit', async () => {
    expect(await run('SELECT SUM(views) AS total, AVG(views) AS mean FROM sales WHERE _id < 3')).toEqual([{ total: '18014398509481986', mean: '9007199254740993.0000' }])
  })

  test('having and order by compare a decimal by its value', async () => {
    expect(await run('SELECT size, SUM(price) AS total FROM sales GROUP BY size HAVING SUM(price) > -10 ORDER BY total')).toEqual([{ size: 'large', total: '-8.95' }, { size: 'small', total: '0.20' }])
    expect(await run('SELECT size FROM sales GROUP BY size HAVING SUM(price) = 0.2')).toEqual([{ size: 'small' }])
    expect(await run('SELECT size FROM sales GROUP BY size HAVING SUM(views) = 9007199254740994')).toEqual([{ size: 'large' }])
  })

  test('numbers, true as 1, dates, and an enum by its listed order', async () => {
    expect(await run('SELECT SUM(weight) AS kg, AVG(weight) AS mean, SUM(paid) AS paid, MIN(day) AS first, MAX(day) AS last, MIN(size) AS low, COUNT(DISTINCT tags) AS tags FROM sales'))
      .toEqual([{ kg: 7.5, mean: 2.5, paid: 2, first: '2024-06-08', last: '2024-06-10', low: 'small', tags: 2 }])
  })

  test.each([
    ['SUM(day)', "Can't work out SUM(day): day is date, not a number. Use min(day), max(day) or count(day)"],
    ['AVG(tags)', "Can't work out AVG(tags): tags is array, not a number. Use count(tags)"],
    ['MIN(tags)', "Can't work out MIN(tags): tags is array, which has no smallest or largest. Use count(tags)"]
  ])('%s', async (call, message) => {
    await expect(query(`SELECT ${call} FROM sales`)).rejects.toThrow(message)
  })
})

describe('what cannot work says what to do', () => {
  test.each([
    ['SELECT title, COUNT(*) FROM tasks', 'Can\'t show "title" with a count or sum of every row: they can have different values in it. Add group by title (after from tasks, and where), show one value with min(title) or max(title), or leave it out of select'],
    ['SELECT status, COUNT(*) FROM tasks GROUP BY status ORDER BY points', 'Can\'t order by "points": rows with the same status can have different values in it. Order by status, or add points to group by'],
    ['SELECT COUNT(*) FROM tasks ORDER BY points', 'Can\'t order by "points": there is one row for all of them. Leave out order by'],
    ['SELECT status, COUNT(*) FROM tasks WHERE COUNT(*) > 1 GROUP BY status', "Can't use COUNT(*) in where, which picks rows before they're grouped. Use having: group by ... having COUNT(*) > 1"],
    ['SELECT status, COUNT(*) FROM tasks GROUP BY status HAVING points > 1', 'Can\'t use "points" in having, which picks groups: rows with the same status can have different values in it. Use where to pick rows before they\'re grouped'],
    ['SELECT * FROM tasks HAVING points > 1', '"having" needs group by, or a count or sum: use where to pick rows'],
    ['SELECT COUNT(*) AS n FROM tasks GROUP BY n', "Can't group by COUNT(*): it's worked out from the groups. Group by a field"],
    ['SELECT SUM(*) FROM tasks', 'sum(...) needs one field: sum(points)'],
    ['SELECT COUNT() FROM tasks', 'count(...) needs one field, or * for every row: count(*)'],
    ['SELECT COUNT(DISTINCT title, status) FROM tasks', 'count(...) needs one field'],
    ['SELECT SUM(point) FROM tasks', 'Unknown field "point" in select: tasks has _id, title, status, points'],
    ['SELECT status FROM tasks GROUP BY state', 'Can\'t show "status"'],
    ['SELECT COUNT(*) FROM tasks GROUP BY state', 'Unknown field "state" in group by'],
    ['SELECT status, COUNT(*) n FROM tasks GROUP BY status', 'Unexpected "n" after "select status, COUNT(*)"'],
    ['SELECT COUNT(*) FROM tasks HAVING', 'Missing a condition after having'],
    ['SELECT COUNT(*) FROM tasks HAVING COUNT(*)', 'Missing a condition after having: COUNT(*)'],
    ['SELECT COUNT(*) FROM tasks HAVING ()', 'Empty brackets in a having clause']
  ])('%s', async (sql, message) => {
    await expect(query(sql)).rejects.toThrow(message)
  })

  test('more than ten calls keep their own names in an error', async () => {
    const calls = Array.from({ length: 11 }, (_, i) => `COUNT(f${i})`).join(', ')
    expect(() => parser(`SELECT title, ${calls} FROM tasks WHERE COUNT(f10) > 1`)).toThrow("Can't use COUNT(f10) in where")
  })
})

test('fields named like the functions, and like the stand-in names, still work', async () => {
  await query('create odd (_id int, count int, call0 int, having int, primary key (_id)); insert odd values (_id = 1, count = 2, call0 = 7, having = 1), (_id = 2, count = 3, call0 = 7, having = 1)')
  expect(await run('SELECT count, call0 FROM odd WHERE count IN (3)')).toEqual([{ count: 3, call0: 7 }])
  expect(await run('SELECT call0, SUM(count) AS total FROM odd GROUP BY call0')).toEqual([{ call0: 7, total: 5 }])
  expect(await run('read odd select having sort having, count desc')).toEqual([{ having: 1 }, { having: 1 }])
})
