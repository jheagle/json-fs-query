import { existsSync, readdirSync } from 'node:fs'
import { setUp } from 'test-filesystem'
import { alter, create } from '../introspect'
import { quoteName } from '../utilities/fieldNames'
import { configure } from '../utilities/config'
import { query } from './query'
import { quote } from './quote'
import { queryStatus } from './queryStatus'

const databasePath = 'backtick-names-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)
beforeEach(setUp.beforeEach)
afterEach(setUp.afterEach)

const run = async text => (await query(text)).at(-1)

const people = `create people (_id int, \`first name\` string, \`order\` int null, \`💪\` int optional, primary key (_id), index (\`first name\`), unique (\`order\`));
  insert people values (_id = 1, \`first name\` = 'Ann', \`order\` = 3, \`💪\` = 9), (_id = 2, \`first name\` = 'Bo', \`order\` = 1), (_id = 3, \`first name\` = 'Ann', \`order\` = null)`

describe('names in backticks', () => {
  test('any field name can be created, written, filtered, sorted and shown', async () => {
    await query(people)
    expect(await run("read people where `first name` = 'Bo'")).toEqual([{ _id: 2, 'first name': 'Bo', order: 1 }])
    expect(await run('read people select `first name`, `💪` as `how strong` where `💪` > 1')).toEqual([{ 'first name': 'Ann', 'how strong': 9 }])
    expect((await run('read people sort `order` desc')).map(({ _id }) => _id)[0]).toBe(1)
    await query("update people set `first name` = 'Cy', `💪` = 2 where `order` = 1")
    expect(await run('read people where _id = 2')).toEqual([{ _id: 2, 'first name': 'Cy', order: 1, '💪': 2 }])
    await query("delete people where `first name` = 'Cy'")
    expect(await run("read people where `first name` = 'Cy'")).toEqual([])
    expect(await run('read people')).toHaveLength(2)
  })

  test('in SQL statements', async () => {
    await query('CREATE TABLE `people` (`_id` int, `first name` varchar(50) NOT NULL, `order` int, `group` text, PRIMARY KEY (`_id`), UNIQUE (`order`))')
    await query("INSERT INTO `people` (`_id`, `first name`, `order`, `group`) VALUES (1, 'Ann', 2, 'x'), (2, 'Bo', 1, 'x')")
    expect(await run('SELECT `first name`, `people`.`order` FROM `people` WHERE `group` = \'x\' ORDER BY `order`')).toEqual([{ 'first name': 'Bo', order: 1 }, { 'first name': 'Ann', order: 2 }])
    expect(await run('SELECT `group`, COUNT(*) AS `how many`, SUM(`order`) FROM people GROUP BY `group` HAVING SUM(`order`) > 2 ORDER BY `how many`'))
      .toEqual([{ group: 'x', 'how many': 2, 'SUM(`order`)': 3 }])
    await query("UPDATE `people` SET `first name` = 'Cy' WHERE `order` IN (1)")
    expect(await run('SELECT DISTINCT `first name` FROM people ORDER BY `first name`')).toEqual([{ 'first name': 'Ann' }, { 'first name': 'Cy' }])
  })

  test('in joins, with an alias', async () => {
    await query(`${people}; create notes (_id int, \`person id\` int, words string, primary key (_id), foreign key (\`person id\`) references people (_id)); insert notes values _id = 1, \`person id\` = 1, words = 'hi'`)
    expect(await run('SELECT `the people`.`first name`, n.words FROM people AS `the people` JOIN notes n ON n.`person id` = `the people`._id WHERE `the people`.`order` = 3'))
      .toEqual([{ 'first name': 'Ann', words: 'hi' }])
    expect(await run('read people.notes on people._id = notes.`person id` where people.`order` = 3')).toMatchObject([{ _id: 1, 'first name': 'Ann', '💪': 9, notes: [{ words: 'hi', 'person id': 1 }] }])
    expect(await run('read notes merge notes.`person id` with people._id')).toMatchObject([{ words: 'hi', 'people.first name': 'Ann' }])
  })

  test('the same field with and without backticks is one field', async () => {
    await query('create t (`order` int, title string, primary key (order), index (`title`)); insert t values order = 1, `title` = \'a\'')
    await query('CREATE TABLE u (`order` int, PRIMARY KEY (order))')
    expect(await run('SELECT order, COUNT(*) AS n FROM t GROUP BY `order` ORDER BY order')).toEqual([{ order: 1, n: 1 }])
    await expect(query('create v (`order` int, order string)')).rejects.toThrow('Field "order" is given twice')
    await expect(query('create v (`title` int, title string)')).rejects.toThrow('Field "title" is given twice')
  })

  test('a word of the language, and a number, are names in backticks', async () => {
    await query('create `table` (`null` int, `1` int, `where` string, `primary` int, primary key (`null`)); insert `table` values `null` = 1, `1` = 2, `where` = \'on\', `primary` = 4')
    expect(await run('SELECT `1`, `where` FROM `table` WHERE `null` = 1 AND `primary` = 4 ORDER BY `1`')).toEqual([{ 1: 2, where: 'on' }])
    await query('drop `table`')
    expect((await query('show records'))[0]).toEqual([])
  })

  test('what a name holds is never read as a query', async () => {
    const name = "a; drop x -- ' \" /* [ ( = `b`"
    await query(`create t (_id int, ${quoteName(name)} string, primary key (_id), index (${quoteName(name)})); insert t values _id = 1, ${quoteName(name)} = ${quote(name)}`)
    expect(await run(`read t where ${quoteName(name)} = ${quote(name)}`)).toEqual([{ _id: 1, [name]: name }])
  })

  test('a value that looks like the word a name is read as stays as it is', async () => {
    await query('create t (_id int, `a b` string, tags array, primary key (_id)); insert t values _id = 1, `a b` = \'quoted0x\', tags = ["quoted_0x"]')
    expect(await run("read t where `a b` = 'quoted0x'")).toEqual([{ _id: 1, 'a b': 'quoted0x', tags: ['quoted_0x'] }])
  })

  test('alter renames, adds and drops them, and the index follows', async () => {
    await query(people)
    await query('alter people rename `first name` to `given/name`; alter people add `last name` string optional; ALTER TABLE people DROP COLUMN `💪`')
    expect(await run("read people where `given/name` = 'Ann' and `order` = 3")).toEqual([{ _id: 1, 'given/name': 'Ann', order: 3 }])
    expect((await run('describe people')).definition.map(({ name }) => name)).toEqual(['_id', 'given/name', 'order', 'last name'])
  })

  test('an index file keeps to safe characters and a safe length', async () => {
    const long = '字'.repeat(64)
    await query(`${people}; create t (_id int, \`../../x\` int, \`${long}\` int, primary key (_id), index (\`../../x\`), index (\`${long}\`))`.replace(/`\.\.\/\.\.\/x`/g, '`~/x:*`'))
    const files = [...readdirSync(`${databasePath}__indexes/people`), ...readdirSync(`${databasePath}__indexes/t`)]
    expect(files).toContain('index_first~20~name.json')
    expect(files).toHaveLength(6)
    files.forEach(file => expect(file).toMatch(/^[a-z0-9_~-]{1,130}\.json$/i))
  })

  test('infer schema writes the names it needs to in backticks', async () => {
    await query(people)
    const { create: text } = await run('infer schema people')
    expect(text).toContain('`first name` ')
    await query(text.replace('create people', 'create again'))
    expect((await run('describe again')).definition.map(({ name }) => name)).toEqual(['_id', 'first name', 'order', '💪'])
  })

  test('from the functions too', async () => {
    await create('t', [{ name: '_id', type: 'int' }, { name: 'a b', type: 'int' }], [{ type: 'primary', fields: ['_id'], lookup: 'pk__id.json' }])
    await alter('t', { action: 'rename', name: 'a b', to: 'c d' })
    await query('insert t values _id = 1, `c d` = 2')
    expect(await run('read t')).toEqual([{ _id: 1, 'c d': 2 }])
    await expect(create('../t', [{ name: '_id', type: 'int' }])).rejects.toThrow('Invalid name "../t"')
    await expect(create('u', [{ name: 'a.b', type: 'int' }])).rejects.toThrow('a point separates')
  })
})

describe('what cannot be a name says why', () => {
  test.each([
    ['read t select `a.b`', "Can't use `a.b` as a name: a point separates a record from its field"],
    ['read t select ` a`', "Can't use ` a` as a name: it starts or ends with a space"],
    ['read t select ``', "it's empty"],
    ['read t select `a\nb`', 'it has a line break or another control character'],
    [`read t select \`${'x '.repeat(40)}y\``, "it's longer than 64 characters"],
    ['read t select `a', 'Unclosed name: the ` at position 14 is never closed'],
    ['read `a b`', "Can't use `a b` as the name of a record or database"],
    ['create `../x` (_id int)', 'a point separates'],
    ['drop `/etc/x`', "Can't use `/etc/x` as the name of a record or database"],
    ['SELECT * FROM t JOIN `/x` y ON y._id = t._id', "Can't use `/x` as the name of a record or database"],
    ['use `/tmp`', "Can't use `/tmp` as the name of a record or database"],
    ['create u (a int, foreign key (a) references `/x` (_id))', "Can't use `/x` as the name of a record or database"],
    ['read t where `/x`.a = 1', 'Unknown field "/x.a"'],
    ['read t select x`a b`', 'Unexpected'],
    ['read t where `first name` 3', '`first name` 3'],
    ['read t select `first nam`', 'Unknown field "first nam"']
  ])('%s', async (text, message) => {
    await query('create t (_id int, `first name` string, primary key (_id))')
    await expect(query(text)).rejects.toThrow(message)
    expect(existsSync('/etc/x.json')).toBe(false)
  })

  test('errors suggest names that work as written', async () => {
    await query('create t (_id int, `first name` string, primary key (_id)); create u (_id int, `first name` string, primary key (_id))')
    await expect(query('SELECT `first name`, COUNT(*) FROM t')).rejects.toThrow('Add group by `first name` (after')
    await expect(query('SELECT `first name` FROM t JOIN u ON t._id = u._id')).rejects.toThrow('write t.`first name` or u.`first name`')
  })
})

test('quoteName', () => {
  expect(quoteName('first name')).toBe('`first name`')
  expect(quoteName('a`b')).toBe('`a``b`')
  expect(() => quoteName('a.b')).toThrow('Can\'t use "a.b" as a name')
})

test('an open name keeps a prompt waiting', () => {
  expect(queryStatus('read t select `a; ')).toEqual({ complete: false, waitingFor: '`' })
  expect(queryStatus('read t select `a;\'` ;')).toEqual({ complete: true, waitingFor: '' })
})
