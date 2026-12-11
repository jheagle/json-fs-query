import { query } from './query'
import { describe as describeRecord } from '../introspect/describe'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'

const databasePath = 'enum-type-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create orders (_id int, status enum('new', 'paid', 'shipped') default 'new', size enum("s", "m", "l") null, primary key (_id), index (status));
    insert orders values _id = 1, status = 'shipped', size = 'm';
    insert orders values _id = 2, size = 'l';
    insert orders values _id = 3, status = 'paid', size = null;
    insert orders values _id = 4, status = 'new', size = 's'`)
})

afterEach(() => setUp.afterEach())

/** The rows of a single read (query gives one result per statement). */
const read = async text => (await query(text))[0]
const ids = rows => rows.map(row => row._id)

describe('an enum field (JFQ-22)', () => {
  test('keeps its listed values, in order, in the schema', async () => {
    const status = (await describeRecord('orders')).find(field => field.name === 'status')
    expect(status).toMatchObject({ type: 'enum', values: ['new', 'paid', 'shipped'], default: 'new' })
  })

  test('stores the values given, and the default when left out', async () => {
    expect((await read('read orders sort _id asc')).map(row => row.status)).toEqual(['shipped', 'new', 'paid', 'new'])
  })

  test('rejects a value not listed, on insert and update', async () => {
    await expect(query("insert orders values _id = 5, status = 'lost'")).rejects.toThrow('is not one of \'new\', \'paid\', \'shipped\'')
    await expect(query("update orders set size = 'xl' where _id = 1")).rejects.toThrow('is not one of \'s\', \'m\', \'l\'')
    expect((await read('read orders where _id = 1'))[0].size).toBe('m')
  })

  test('sorts in the listed order, not as text', async () => {
    expect(ids(await read('read orders sort status asc, _id asc'))).toEqual([2, 4, 3, 1])
    expect(ids(await read('read orders sort status desc, _id asc'))).toEqual([1, 3, 2, 4])
    // null before the values, as for any field
    expect(ids(await read('read orders sort size asc'))).toEqual([3, 4, 1, 2])
  })

  test('compares as text in where, through the index too', async () => {
    expect(ids(await read("read orders where status = 'new' sort _id asc"))).toEqual([2, 4])
    expect(ids(await read("read orders where status in ['paid', 'shipped'] sort _id asc"))).toEqual([1, 3])
  })

  test('alter can add an enum field, and checks the default and existing rows', async () => {
    await query("alter orders add channel enum('web', 'shop') default 'web'")
    expect((await read('read orders where _id = 1'))[0].channel).toBe('web')
    await expect(query("alter orders add kind enum('a', 'b') default 'c'")).rejects.toThrow('is not one of')
  })

  test('a create with a bad enum is an error', async () => {
    await expect(query('create t (_id int, s enum, primary key (_id))')).rejects.toThrow('list its values')
    await expect(query('create t (_id int, s enum(new, paid), primary key (_id))')).rejects.toThrow('as quoted strings')
    await expect(query("create t (_id int, s enum('a', 'a'), primary key (_id))")).rejects.toThrow('the same enum value twice')
    await expect(query("create t (_id int, s enum('a', 'b') default 'c', primary key (_id))")).rejects.toThrow('is not one of')
  })
})
