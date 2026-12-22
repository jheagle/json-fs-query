import { query } from './query'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { insertEntity } from './insertEntity'

const databasePath = 'bigint-type-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

const [low, big, next, max] = ['-9223372036854775808', '9007199254740992', '9007199254740993', '9223372036854775807']

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create posts (_id bigint, parent bigint optional, n int optional, x number optional, s string optional, d decimal(30, 2) optional, primary key (_id), index (parent));
    insert posts values (_id = ${next}), (_id = ${big}, parent = ${next}), (_id = 5), (_id = '10'), (_id = ${max}), (_id = ${low})`)
})

afterEach(setUp.afterEach)

const ids = async text => (await query(`read posts ${text}`))[0].map(row => row._id)

describe('bigint fields (JFQ-24)', () => {
  test('keep every digit, and sort by value', async () => {
    expect(await ids('sort _id')).toEqual([low, '5', '10', big, next, max])
  })

  test.each([
    [`_id = ${next}`, [next]],
    [`_id = '${next}'`, [next]],
    ["_id = '005'", ['5']],
    ['_id = 5.0', ['5']],
    ['_id = 5.5', []],
    ['_id > 5.5 and _id < 11', ['10']],
    [`_id > ${big}`, [next, max]],
    [`_id between [6, '${big}']`, ['10', big]],
    [`_id in [5, '${next}']`, ['5', next]],
    [`parent = ${next}`, [big]],
    [`parent = ${big}`, []],
    ['_id = 9.007199254740993e15', [next]],
    ['_id < 1e20 and _id > 9e18', [max]]
  ])('where %s', async (where, expected) => {
    expect((await ids(`where ${where} sort _id`))).toEqual(expected)
  })

  test.each([
    ['9223372036854775808', 'out of range'], ['-9223372036854775809', 'out of range'], ['1e20', 'out of range'],
    ['1.5', 'not a valid bigint'], ["'abc'", 'not a valid bigint'], ["''", 'not a valid bigint'], ['true', 'not a valid bigint']
  ])('refuse %s', async (value, message) => {
    await expect(query(`insert posts values _id = ${value}`)).rejects.toThrow(message)
  })

  test('a key is the same however it is written', async () => {
    await expect(query(`insert posts values _id = '0${next}'`)).rejects.toThrow('Duplicate')
    await query(`update posts set parent = ${max} where _id = ${next}`)
    expect(await ids(`where parent = ${max}`)).toEqual([next])
  })

  test('a default is exact', async () => {
    await query(`alter posts add owner bigint default ${next}`)
    expect((await query('read posts where _id = 5'))[0][0].owner).toBe(next)
  })

  test('from JavaScript, take a BigInt or text, not a number that may be rounded', async () => {
    await insertEntity('posts', [{ _id: BigInt('9007199254740995') }, { _id: 7 }])
    expect(await ids('where _id = 9007199254740995 or _id = 7 sort _id')).toEqual(['7', '9007199254740995'])
    await expect(insertEntity('posts', [{ _id: 2 ** 53 }])).rejects.toThrow('too large to be exact')
  })

  test('a decimal field takes an unquoted long whole number too', async () => {
    await query('update posts set d = 1234567890123456789012 where _id = 5')
    expect((await query('read posts where d = 1234567890123456789012'))[0][0].d).toBe('1234567890123456789012.00')
  })

  test.each(['n', 'x', 's'])('field %s of another type still refuses one, and nothing changes', async name => {
    for (const text of [`insert posts values (_id = 77), (_id = 78, ${name} = ${next})`, `update posts set ${name} = 1e20`, `read posts where ${name} = ${next}`, `delete posts where _id = 5 or ${name} != ${next}`]) {
      await expect(query(text)).rejects.toThrow('too large to store exactly')
    }
    expect(await ids('')).toHaveLength(6)
  })
})
