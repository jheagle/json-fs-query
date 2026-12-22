import { query } from './query'
import { parser } from './parser'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { create } from '../introspect/create'

const databasePath = 'infer-schema-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  // 'any' is no known type, so these fields hold whatever they are given
  const fields = ['day', 'status', 'reps', 'note', 'weight'].map(name => ({ name, type: 'any', optional: true, nullable: true }))
  await create('log', [{ name: '_id', type: 'int' }, ...fields], [{ type: 'primary', fields: ['_id'], lookup: 'pk__id.json' }])
  await query(`insert log values (_id = 1, day = '2024-06-01', status = 'it\\'s done', reps = 5, note = null, weight = 2.5),
    (_id = 2, day = '2024-06-02', status = 'it\\'s done', reps = null, note = null), (_id = 3, day = '2024-06-03', status = 'new', reps = 8, note = null), (_id = 4, day = '2024-06-04', status = 'new', reps = 8, note = null)`)
})

afterEach(setUp.afterEach)

describe('infer schema (JFQ-17)', () => {
  test('suggests the fields, and a create statement that takes every row', async () => {
    const [before] = await query('describe log')
    const [{ definition, create: statement, unclear }] = await query('INFER schema log')
    expect(statement).toBe("create log (_id int, day date, status enum('it\\'s done', 'new'), reps int null, weight number optional)")
    expect(unclear).toEqual([{ name: 'note', reason: 'it is null in every row that has it' }])
    expect(parser(statement)[0].create.definition.map(({ name, type }) => [name, type])).toEqual(definition.map(({ name, type }) => [name, type]))
    expect((await query('describe log'))[0]).toEqual(before)

    const [rows] = await query('read log')
    const [made] = await query(statement.replace('create log', 'create copy'))
    expect(made.definition).toEqual(definition)
    await query('insert copy values (_id = 1, day = \'2024-06-01\', status = \'it\\\'s done\', reps = 5, weight = 2.5), (_id = 2, day = \'2024-06-02\', status = \'it\\\'s done\', reps = null)')
    expect((await query('read copy'))[0]).toEqual(rows.slice(0, 2).map(({ note, ...row }) => row))
  })

  test('a record that does not exist, or has no rows, is an error', async () => {
    await expect(query('infer schema nope')).rejects.toThrow('Record "nope" doesn\'t exist')
    await query('create bare (_id int)')
    await expect(query('infer schema bare')).rejects.toThrow('has no rows')
  })

  test.each([['infer log', 'Expected: infer schema <name>'], ['infer schema', 'Expected: infer schema <name>'], ['infer schema __RECORDS', 'reserved'],
    ['infer schema log where a = 1', 'Unrecognized query value: where a = 1'], ['infer schema log read log', 'Missing ; before: read log'], ['read log infer schema log', 'Missing ; before']])('%s is an error', (text, message) => {
    expect(() => parser(text)).toThrow(message)
  })
})
