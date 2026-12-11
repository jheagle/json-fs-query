import { query } from './query'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'

const databasePath = 'number-type-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create lifts (_id int, name string, weight number, ratio number null, primary key (_id), index (weight));
    insert lifts values _id = 1, name = 'bench', weight = 102.5, ratio = 0.75;
    insert lifts values _id = 2, name = 'squat', weight = '140', ratio = null;
    insert lifts values _id = 3, name = 'curl', weight = 12.25, ratio = -0.5;
    insert lifts values _id = 4, name = 'press', weight = 2.5e1, ratio = 1e-3`)
})

afterEach(() => setUp.afterEach())

/** The rows of a single read (query gives one result per statement). */
const read = async text => (await query(text))[0]
const names = rows => rows.map(row => row.name)

describe('a number field (JFQ-19)', () => {
  test('stores fractions, negatives, exponents and numeric text as numbers', async () => {
    const rows = await read('read lifts sort _id asc')
    expect(rows.map(row => row.weight)).toEqual([102.5, 140, 12.25, 25])
    expect(rows.map(row => row.ratio)).toEqual([0.75, null, -0.5, 0.001])
  })

  test('compares and sorts as numbers, numeric text included', async () => {
    expect(names(await read('read lifts where weight > 100 sort weight asc'))).toEqual(['bench', 'squat'])
    expect(names(await read("read lifts where weight > '100' sort weight asc"))).toEqual(['bench', 'squat'])
    expect(names(await read('read lifts where weight between [12.25, 25] sort weight asc'))).toEqual(['curl', 'press'])
    expect(names(await read('read lifts sort weight desc'))).toEqual(['squat', 'bench', 'press', 'curl'])
  })

  test('finds a value through its index whether the literal is a number or text', async () => {
    expect(names(await read('read lifts where weight = 102.5'))).toEqual(['bench'])
    expect(names(await read("read lifts where weight = '102.5'"))).toEqual(['bench'])
    expect(names(await read('read lifts where weight in [25, 140] sort _id asc'))).toEqual(['squat', 'press'])
  })

  test('null never matches an ordering comparison', async () => {
    expect(names(await read('read lifts where ratio < 1 sort _id asc'))).toEqual(['bench', 'curl', 'press'])
    expect(names(await read('read lifts where ratio is null'))).toEqual(['squat'])
  })

  test('rejects what is not a number, on insert and update', async () => {
    await expect(query("insert lifts values _id = 5, name = 'row', weight = 'heavy'")).rejects.toThrow('is not a valid number')
    await expect(query("update lifts set weight = '' where _id = 1")).rejects.toThrow('is not a valid number')
    expect((await read('read lifts where _id = 1'))[0].weight).toBe(102.5)
  })

  test('takes a number default', async () => {
    await query(`create plates (_id int, kg number default 2.5, primary key (_id));
      insert plates values _id = 1`)
    expect((await read('read plates'))[0].kg).toBe(2.5)
  })
})
