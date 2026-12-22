import { existsSync } from 'fs'
import { query } from './query'
import { alter, create } from '../../index'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'

const databasePath = 'date-types-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create runs (_id int, day date, started timestamp null, primary key (_id), index (day), index (started));
    insert runs values _id = 1, day = '2024-06-02', started = '2024-06-02T10:00:00-04:00';
    insert runs values _id = 2, day = '2023-12-31', started = '2024-06-02T13:59:59Z';
    insert runs values _id = 3, day = '2024-06-10', started = '2024-06-02T23:00:00+09:00';
    insert runs values _id = 4, day = '2024-06-03', started = null`)
})

afterEach(async () => {
  jest.useRealTimers()
  configure({ timezone: undefined })
  await setUp.afterEach()
})

/** The rows of a single read (query gives one result per statement). */
const read = async text => (await query(text))[0]
const ids = rows => rows.map(row => row._id)
/** 9 pm on June 2 in Toronto: already June 3 in UTC. */
const atNinePm = () => jest.useFakeTimers({ now: new Date('2024-06-03T01:00:00Z'), advanceTimers: true })

describe('date and timestamp fields (JFQ-20)', () => {
  test('a timestamp is stored in UTC, a date as it is', async () => {
    expect((await read('read runs where _id = 1'))[0]).toEqual({ _id: 1, day: '2024-06-02', started: '2024-06-02T14:00:00.000Z' })
  })

  test('values that are not one are refused, on insert and update', async () => {
    await expect(query("insert runs values _id = 5, day = '2024-02-30'")).rejects.toThrow('is not a valid date')
    await expect(query("insert runs values _id = 5, day = '2024-06-02', started = '2024-06-02T10:00:00'")).rejects.toThrow('ISO 8601 with an offset')
    await expect(query("update runs set day = 'today' where _id = 1")).rejects.toThrow('is not a valid date')
  })

  test('sort in time order, null first', async () => {
    expect(ids(await read('read runs sort day asc'))).toEqual([2, 1, 4, 3])
    expect(ids(await read('read runs sort started asc, _id asc'))).toEqual([4, 2, 1, 3])
  })

  test('where compares moments, however the offset is written, through the index too', async () => {
    expect(ids(await read("read runs where started = '2024-06-02T14:00:00Z' sort _id"))).toEqual([1, 3])
    expect(ids(await read("read runs where started < '2024-06-02T10:00:00-04:00'"))).toEqual([2])
    expect(ids(await read("read runs where started in ['2024-06-02T15:00:00+01:00'] sort _id"))).toEqual([1, 3])
    expect(ids(await read("read runs where day between ['2024-06-01', '2024-06-03'] sort _id"))).toEqual([1, 4])
  })

  test('the same moment is a duplicate in a unique key, however it is written', async () => {
    await query("create events (_id int, at timestamp, primary key (_id), unique (at)); insert events values _id = 1, at = '2024-06-02T14:00:00Z'")
    await expect(query("insert events values _id = 2, at = '2024-06-02T10:00:00-04:00'")).rejects.toThrow()
  })

  test('a timestamp primary key names its file without colons, and its rows can be found, changed and deleted', async () => {
    await query("create log (at timestamp, note string, primary key (at)); insert log values at = '2024-06-02T14:00:00Z', note = 'a'")
    expect(existsSync(`${databasePath}log/2024-06-02T14-00-00.000Z.json`)).toBe(true)
    await query("update log set note = 'b' where at = '2024-06-02T10:00:00-04:00'")
    expect(await read('read log')).toEqual([{ at: '2024-06-02T14:00:00.000Z', note: 'b' }])
    await query("delete log where at = '2024-06-02T14:00:00Z'")
    expect(await read('read log')).toEqual([])
  })
})

describe('default today and default now (JFQ-20)', () => {
  test('are the date in the configured timezone and the moment, when the row is written', async () => {
    await query('create notes (_id int, day date default today, at timestamp default now, primary key (_id))')
    atNinePm()
    configure({ timezone: 'America/Toronto' })
    await query('insert notes values _id = 1')
    configure({ timezone: 'UTC' })
    await query('insert notes values _id = 2')
    const rows = await read('read notes sort _id')
    expect(rows.map(row => row.day)).toEqual(['2024-06-02', '2024-06-03'])
    rows.forEach(row => expect(row.at).toMatch(/^2024-06-03T01:00:0\d\.\d{3}Z$/))
  })

  test('every row of one insert gets the same moment, and a value given is kept', async () => {
    await query("create notes (_id int, at timestamp default now, primary key (_id)); insert notes values (_id = 1), (_id = 2), (_id = 3, at = '2020-01-01T00:00:00Z')")
    const [first, second, third] = (await read('read notes sort _id')).map(row => row.at)
    expect(second).toBe(first)
    expect(third).toBe('2020-01-01T00:00:00.000Z')
  })

  test('alter fills existing rows with them, and normalizes a plain default', async () => {
    atNinePm()
    configure({ timezone: 'America/Toronto' })
    await query('alter runs add added date default today')
    await query("alter runs add checked timestamp default '2024-01-01T00:00:00-05:00'")
    expect((await read('read runs where _id = 1'))[0]).toMatchObject({ added: '2024-06-02', checked: '2024-01-01T05:00:00.000Z' })
  })

  test('work from the functions too, as the texts today and now', async () => {
    atNinePm()
    configure({ timezone: 'UTC' })
    await create('visits', [{ name: '_id', type: 'int' }, { name: 'day', type: 'date', useDefault: true, defaultValue: 'today' }], [{ type: 'primary', fields: ['_id'], lookup: 'pk__id.json' }])
    await query('insert visits values _id = 1')
    await alter('visits', { action: 'add', field: { name: 'at', type: 'timestamp', useDefault: true, defaultValue: 'now' } })
    expect((await read('read visits'))[0]).toMatchObject({ _id: 1, day: '2024-06-03', at: expect.stringMatching(/^2024-06-03T01:00/) })
  })

  test('belong to their own type, and are ordinary text in a string field', async () => {
    await expect(query('create t (_id int, day date default now, primary key (_id))')).rejects.toThrow('"default now" is for a timestamp field, and "day" is date')
    await expect(query('create t (_id int, note string default today, primary key (_id))')).rejects.toThrow('is for a date field')
    await expect(query("create t (_id int, day date default 'soon', primary key (_id))")).rejects.toThrow('Invalid default for field "day"')
    await query("create t (_id int, note string default 'today', primary key (_id)); insert t values _id = 1")
    expect((await read('read t'))[0].note).toBe('today')
  })
})
