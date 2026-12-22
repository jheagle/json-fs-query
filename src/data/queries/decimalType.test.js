import { query } from './query'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { create } from '../introspect/create'
import { describe as describeRecord } from '../introspect/describe'

const databasePath = 'decimal-type-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create orders (_id int, total decimal(10, 2) default 0, rate decimal(40, 30) optional, code decimal optional, primary key (_id), index (total));
    insert orders values (_id = 1, total = 12.5), (_id = 2, total = '9.99'), (_id = 3, total = 100), (_id = 4, total = -3.005), (_id = 5)`)
})

afterEach(setUp.afterEach)

const rows = async text => (await query(`read orders ${text}`))[0]
const ids = async where => (await rows(`where ${where}`)).map(row => row._id).sort()
const long = '0.123456789012345678901234567891'

describe('decimal fields (JFQ-24)', () => {
  test('are stored rounded and padded, as text', async () => {
    expect((await rows('sort _id')).map(row => row.total)).toEqual(['12.50', '9.99', '100.00', '-3.01', '0.00'])
  })

  test.each([
    ['total = 12.5', [1]],
    ["total = '12.500'", [1]],
    ['total != 12.5', [2, 3, 4, 5]],
    ['total > 9.99', [1, 3]],
    ['total <= 0', [4, 5]],
    ['total between [9, 13]', [1, 2]],
    ["total in [100, '9.990']", [2, 3]],
    ["total = 'abc'", []],
    ["total like '%.50'", [1]]
  ])('where %s', async (where, expected) => {
    expect(await ids(where)).toEqual(expected)
  })

  test('sort by value', async () => {
    expect((await rows('sort total desc')).map(row => row._id)).toEqual([3, 1, 2, 5, 4])
  })

  test('keep every digit of an unquoted number, in insert, update and where', async () => {
    await query(`insert orders values _id = 6, rate = ${long}; insert orders values (_id = 7, rate = 1), (_id = 8, rate = ${long})`)
    expect(await ids(`rate = ${long}`)).toEqual([6, 8])
    expect(await ids('rate = 0.123456789012345678901234567892')).toEqual([])
    await query(`update orders set rate = ${long} where _id = 1`)
    expect((await rows('where _id = 1'))[0].rate).toBe(long)
    await query(`update orders set rate = ${long}, rate = 2 where _id = 1`)
    expect((await rows('where _id = 1'))[0].rate).toBe(`2.${'0'.repeat(30)}`)
  })

  test('a long number in another type of field is still the nearest double', async () => {
    await query(`create points (_id int, x number, primary key (_id)); insert points values _id = 1, x = ${long}`)
    expect((await query(`read points where x = ${long}`))[0]).toEqual([{ _id: 1, x: Number(long) }])
  })

  test('refuse a value that does not fit, and change nothing', async () => {
    await expect(query('insert orders values _id = 9, total = 123456789')).rejects.toThrow('too large for decimal(10, 2)')
    await expect(query("update orders set total = 'abc' where _id = 1")).rejects.toThrow('is not a valid decimal')
    expect(await ids('total = 12.5')).toEqual([1])
  })

  test('are the same key however they are written', async () => {
    await query('create prices (amount decimal(5, 2), region int, tier decimal(3, 1), primary key (amount), unique (region, tier)); insert prices values amount = 1.5, region = 1, tier = 2')
    await expect(query("insert prices values amount = '1.50', region = 2, tier = 2")).rejects.toThrow('Duplicate')
    await expect(query("insert prices values amount = 3, region = 1, tier = '2.0'")).rejects.toThrow('Duplicate')
    await expect(query('insert prices values (amount = 4, region = 3, tier = 1), (amount = 4.001, region = 4, tier = 1)')).rejects.toThrow('Duplicate')
  })

  test('join by value, and foreign keys find the row', async () => {
    await query(`create rates (rate decimal(5, 2), name string, primary key (rate));
      insert rates values rate = 1.5, name = 'low';
      create uses (_id int, rate decimal(6, 3), primary key (_id), foreign key (rate) references rates (rate));
      insert uses values _id = 1, rate = 1.5`)
    await expect(query('insert uses values _id = 2, rate = 1.6')).rejects.toThrow()
    const [found] = await query('read uses.rates on uses.rate = rates.rate')
    expect(found[0].rates.map(rate => rate.name)).toEqual(['low'])
  })

  test('a default and an added field are exact and padded', async () => {
    await query(`alter orders add fee decimal(32, 30) default ${long}`)
    expect((await rows('where _id = 1'))[0].fee).toBe(long)
    await query('insert orders values _id = 10')
    expect((await rows('where _id = 10'))[0].fee).toBe(long)
  })

  test('the size is in the definition, (10, 0) when left out', async () => {
    const fields = await describeRecord('orders')
    expect(fields.find(field => field.name === 'total')).toMatchObject({ type: 'decimal', precision: 10, scale: 2 })
    expect(fields.find(field => field.name === 'code')).toMatchObject({ type: 'decimal', precision: 10, scale: 0 })
    expect(await create('made', [{ name: '_id', type: 'int' }, { name: 'x', type: 'decimal', precision: 4, scale: 1 }])).toBeTruthy()
  })

  test.each(['decimal(0)', 'decimal(66)', 'decimal(5, 6)', 'decimal(40, 31)', 'decimal()', 'decimal(a)', 'decimal(5, 2) default 1000', "decimal default 'x'"])('refuse the field %s', async type => {
    await expect(query(`create bad (_id int, x ${type}, primary key (_id))`)).rejects.toThrow()
    await expect(create('worse', [{ name: 'x', type: 'decimal', precision: 2.5, scale: 1 }])).rejects.toThrow("can't be decimal")
  })
})
