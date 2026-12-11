import { query } from './query'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'

const databasePath = 'object-literals-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query('create settings (_id int, prefs object, extra object null default {"theme": \'dark\'}, tags array optional, primary key (_id))')
})

afterEach(() => setUp.afterEach())

/** The rows of a single read (query gives one result per statement). */
const read = async text => (await query(text))[0]

describe('object literals (JFQ-23)', () => {
  test('insert stores an object, nested values and either quote included', async () => {
    await query('insert settings values _id = 1, prefs = {"units": \'kg\', "days": [\'mon\', \'thu\'], "plates": {"bar": 45, "steps": [2.5, 5]}, "note": "a; b ] }"}')
    expect((await read('read settings'))[0].prefs).toEqual({ units: 'kg', days: ['mon', 'thu'], plates: { bar: 45, steps: [2.5, 5] }, note: 'a; b ] }' })
  })

  test('an object default is used when the field is left out', async () => {
    await query('insert settings values _id = 1, prefs = {}')
    expect((await read('read settings'))[0]).toMatchObject({ prefs: {}, extra: { theme: 'dark' } })
  })

  test('update replaces an object', async () => {
    await query(`insert settings values _id = 1, prefs = {"units": 'kg'};
      update settings set prefs = {"units": 'lb', "rest": 90} where _id = 1`)
    expect((await read('read settings'))[0].prefs).toEqual({ units: 'lb', rest: 90 })
  })

  test('arrays of objects work too', async () => {
    await query('insert settings values _id = 1, prefs = {}, tags = [{"name": \'a\'}, {"name": \'b\'}]')
    expect((await read('read settings'))[0].tags).toEqual([{ name: 'a' }, { name: 'b' }])
  })

  test('the field type still applies: an object field rejects an array, an array field an object', async () => {
    await expect(query('insert settings values _id = 1, prefs = [1, 2]')).rejects.toThrow('is not a valid object')
    await expect(query('insert settings values _id = 2, prefs = {}, tags = {"a": 1}')).rejects.toThrow('is not a valid array')
  })

  test('a literal that is not valid JSON is an error that says so', async () => {
    await expect(query('insert settings values _id = 1, prefs = {units: 1}')).rejects.toThrow('Invalid object {units: 1}')
    await expect(query('insert settings values _id = 1, prefs = {"a": 1')).rejects.toThrow('Unclosed bracket')
    await expect(query('insert settings values _id = 1, prefs = {"a": 1]')).rejects.toThrow('Unexpected ]')
    await expect(query('insert settings values _id = 1, prefs = {"n": 9007199254740993}')).rejects.toThrow('too large to store exactly')
  })

  test('an object in where is an error, not a silent no-match', async () => {
    await expect(query('read settings where prefs = {"units": \'kg\'}')).rejects.toThrow("can't compare an object")
  })
})
