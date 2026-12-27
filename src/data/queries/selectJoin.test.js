import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { query } from './query'

const databasePath = 'select-join-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create people (_id int, name string, boss int null, primary key (_id));
    create tasks (_id int, title string, owner int null, points int null, tags array optional, primary key (_id), index (owner));
    create notes (_id int, task_id int, words string, primary key (_id));
    insert people values (_id = 1, name = 'Ann', boss = null), (_id = 2, name = 'Bo', boss = 1), (_id = 3, name = 'Cy', boss = 1);
    insert tasks values (_id = 1, title = 'Paint', owner = 1, points = 3, tags = ['a']), (_id = 2, title = 'Sand', owner = 2, points = 1),
      (_id = 3, title = 'Fill', owner = null, points = null), (_id = 4, title = 'Oil', owner = 1, points = 5);
    insert notes values (_id = 1, task_id = 1, words = 'red'), (_id = 2, task_id = 1, words = 'blue'), (_id = 3, task_id = 4, words = 'slow')`)
})
afterEach(setUp.afterEach)

const run = async text => (await query(text)).at(-1)

describe('join', () => {
  test('one row for each match, and none for a row without one', async () => {
    expect(await run('SELECT title, name FROM tasks JOIN people ON tasks.owner = people._id'))
      .toEqual([{ title: 'Paint', name: 'Ann' }, { title: 'Sand', name: 'Bo' }, { title: 'Oil', name: 'Ann' }])
    expect(await run('SELECT name, title FROM people INNER JOIN tasks ON owner = people._id'))
      .toEqual([{ name: 'Ann', title: 'Paint' }, { name: 'Ann', title: 'Oil' }, { name: 'Bo', title: 'Sand' }])
  })

  test('left join keeps the row, with null in the joined fields', async () => {
    expect(await run('SELECT title, name FROM tasks LEFT JOIN people ON tasks.owner = people._id'))
      .toEqual([{ title: 'Paint', name: 'Ann' }, { title: 'Sand', name: 'Bo' }, { title: 'Fill', name: null }, { title: 'Oil', name: 'Ann' }])
    expect(await run('SELECT title FROM tasks LEFT OUTER JOIN people ON tasks.owner = people._id WHERE people._id IS NULL')).toEqual([{ title: 'Fill' }])
  })

  test('aliases, with and without as, and a record joined to itself', async () => {
    expect(await run('SELECT t.title, p.name AS who FROM tasks AS t JOIN people p ON (p._id=t.owner) WHERE t.points>1'))
      .toEqual([{ title: 'Paint', who: 'Ann' }, { title: 'Oil', who: 'Ann' }])
    expect(await run('SELECT p.name, b.name AS boss FROM people p LEFT JOIN people b ON p.boss = b._id'))
      .toEqual([{ name: 'Ann', boss: null }, { name: 'Bo', boss: 'Ann' }, { name: 'Cy', boss: 'Ann' }])
  })

  test('an alias works without a join too', async () => {
    expect(await run('SELECT t.title FROM tasks t WHERE t.points > 3 ORDER BY t.title')).toEqual([{ title: 'Oil' }])
    expect(await run('SELECT t.owner, COUNT(t.title) AS n FROM tasks AS t GROUP BY t.owner HAVING COUNT(t.title) > 1')).toEqual([{ owner: 1, n: 2 }])
  })

  test('through a linking record, whose own fields are there too', async () => {
    expect(await run('SELECT p.name, title, words FROM people p JOIN tasks t ON t.owner = p._id JOIN notes n ON n.task_id = t._id ORDER BY words'))
      .toEqual([{ name: 'Ann', title: 'Paint', words: 'blue' }, { name: 'Ann', title: 'Paint', words: 'red' }, { name: 'Ann', title: 'Oil', words: 'slow' }])
  })

  test('more conditions in on: with left join they pick matches, in where they pick rows', async () => {
    expect(await run('SELECT name, title FROM people p LEFT JOIN tasks t ON t.owner = p._id AND t.points > 3'))
      .toEqual([{ name: 'Ann', title: 'Oil' }, { name: 'Bo', title: null }, { name: 'Cy', title: null }])
    expect(await run('SELECT name, title FROM people p LEFT JOIN tasks t ON t.owner = p._id WHERE t.points > 3')).toEqual([{ name: 'Ann', title: 'Oil' }])
    expect(await run('SELECT name, title FROM people p LEFT JOIN tasks t ON t.owner = p._id AND t.points IS NOT NULL AND t._id NOT IN (1, 2)'))
      .toEqual([{ name: 'Ann', title: 'Oil' }, { name: 'Bo', title: null }, { name: 'Cy', title: null }])
    expect(await run('SELECT a._id AS a, b._id AS b FROM tasks a JOIN tasks b ON a.points < b.points AND b._id IN (1, 4)'))
      .toEqual([{ a: 1, b: 4 }, { a: 2, b: 1 }, { a: 2, b: 4 }])
    expect(await run('SELECT a._id AS a, b._id AS b FROM tasks a JOIN tasks b ON b.points > a.points AND a.owner = b.owner')).toEqual([{ a: 1, b: 4 }])
  })

  test('* gives the first record\'s fields by name, and the joined ones with their record\'s', async () => {
    expect(await run('SELECT * FROM notes JOIN tasks t ON task_id = t._id WHERE notes._id = 3'))
      .toEqual([{ _id: 3, task_id: 4, words: 'slow', 't._id': 4, 't.title': 'Oil', 't.owner': 1, 't.points': 5 }])
  })

  test('group by, having, order by, distinct and limit work on the joined rows', async () => {
    expect(await run('SELECT name, COUNT(t._id) AS n, SUM(points) FROM people p LEFT JOIN tasks t ON t.owner = p._id GROUP BY p.name ORDER BY n DESC, name'))
      .toEqual([{ name: 'Ann', n: 2, 'SUM(points)': 8 }, { name: 'Bo', n: 1, 'SUM(points)': 1 }, { name: 'Cy', n: 0, 'SUM(points)': null }])
    expect(await run('SELECT name FROM people p JOIN tasks t ON t.owner = p._id GROUP BY name HAVING COUNT(*) > 1')).toEqual([{ name: 'Ann' }])
    expect(await run('SELECT DISTINCT p.name AS who FROM people p JOIN tasks t ON t.owner = p._id ORDER BY who DESC LIMIT 1')).toEqual([{ who: 'Bo' }])
    expect(await run('SELECT COUNT(*) AS n FROM people p JOIN tasks t ON t.owner = p._id')).toEqual([{ n: 3 }])
  })

  test('an array on two rows is not the same array', async () => {
    const rows = await run('SELECT words, tags FROM tasks t JOIN notes n ON n.task_id = t._id WHERE t._id = 1')
    rows[0].tags.push('b')
    expect(rows[1].tags).toEqual(['a'])
  })

  test('fields of different types match by value', async () => {
    await query("create links (_id string, task string, price decimal(5, 2), primary key (_id)); insert links values (_id = 'x', task = '4', price = 5)")
    expect(await run('SELECT title FROM links JOIN tasks t ON links.task = t._id')).toEqual([{ title: 'Oil' }])
    expect(await run('SELECT title FROM tasks t JOIN links l ON t.points = l.price')).toEqual([{ title: 'Oil' }])
  })

  test('a name that looks like a join word stays a name', async () => {
    await query("create odd (_id int, left int, on string, primary key (_id)); insert odd values (_id = 1, left = 2, on = 'yes')")
    expect(await run("SELECT title, o.on FROM odd o JOIN tasks t ON o.left = t._id AND o.on = 'yes' WHERE title <> 'a join b'")).toEqual([{ title: 'Sand', on: 'yes' }])
  })
})

describe('what cannot work says what to do', () => {
  test.each([
    ['SELECT title FROM tasks JOIN people', '"join people" needs on, with the fields that match: join people on tasks.<field> = people.<field>'],
    ['SELECT title FROM tasks, people', 'Join the records with join and on: from tasks join <record> on tasks.<field> = <record>.<field>'],
    ['SELECT title FROM tasks RIGHT JOIN people ON owner = people._id', '"right join" isn\'t supported: use join or left join, with the records the other way around'],
    ['SELECT title FROM tasks FULL OUTER JOIN people ON owner = people._id', '"full join" isn\'t supported: use join or left join'],
    ['SELECT title FROM tasks JOIN people ON owner = people._id OR owner = 1', '"on" takes conditions joined with and'],
    ['SELECT title FROM tasks JOIN people ON owner', 'Missing a condition after on'],
    ['SELECT title FROM tasks JOIN tasks ON owner = _id', '"tasks" is in from twice: give one another name, as in join tasks as other on ...'],
    ['SELECT title, _id FROM tasks JOIN people ON owner = people._id', '"_id" is in more than one record: write tasks._id or people._id'],
    ['SELECT nope FROM tasks t JOIN people ON owner = people._id', 'Unknown field "nope": t has _id, title, owner, points, tags; people has _id, name, boss'],
    ['SELECT people.nope FROM tasks t JOIN people ON owner = people._id', 'Unknown field "people.nope": people has _id, name, boss'],
    ['SELECT tasks.title FROM tasks t JOIN people ON owner = people._id', '"tasks" (in tasks.title) isn\'t in this select, which has t (tasks), people'],
    ['SELECT title FROM tasks t JOIN people p ON n.task_id = p._id JOIN notes n ON n._id = p._id', '"n" (in n.task_id) isn\'t in this select, which has t (tasks), people'.replace('people', 'p (people)')],
    ['SELECT t.title, n._id, t._id FROM tasks t JOIN notes n ON task_id = t._id', 'Two of the selected fields are called "_id": give one another name with as, like t._id as other_id'],
    ['SELECT t.* FROM tasks t JOIN people p ON owner = p._id', '"t.*" isn\'t supported: name the fields to show, or use * for all of them'],
    ['SELECT name, title FROM tasks JOIN people ON owner = people._id GROUP BY name', 'Can\'t show "tasks.title": rows with the same people.name can have different values in it'],
    ['SELECT name, SUM(title) FROM tasks JOIN people ON owner = people._id GROUP BY name', "Can't work out SUM(title): tasks.title is string, not a number"],
    ['SELECT name FROM tasks JOIN people ON owner = people._id WHERE COUNT(*) > 1', "Can't use COUNT(*) in where"],
    ['SELECT title FROM tasks JOIN nowhere ON owner = nowhere._id', 'Record "nowhere" doesn\'t exist']
  ])('%s', async (sql, message) => {
    await expect(query(sql)).rejects.toThrow(message)
  })
})
