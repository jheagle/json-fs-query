import { writeFileSync } from 'node:fs'
import { setUp } from 'test-filesystem'
import { create, query } from '../../index'
import { configure } from '../utilities/config'

const databasePath = 'reserved-names-database/'
setUp.setDefaults(databasePath)
beforeEach(async () => {
  configure({ databasePath, databasesPath: undefined, database: undefined })
  await setUp.beforeEach()
})
afterEach(async () => {
  configure({ databasePath, databasesPath: undefined, database: undefined })
  await setUp.afterEach()
})

describe('names starting with __', () => {
  test.each(['__lock', '__journal', '__indexes', '__packed', '__mine'])('a record cannot be called %s, and the database still works after', async name => {
    const message = `Can't create "${name}": names starting with __ are reserved`
    await expect(query(`create ${name} (id int, primary key (id))`)).rejects.toThrow(message)
    await expect(query(`CREATE TABLE \`${name}\` (id int primary key)`)).rejects.toThrow(message)
    await expect(create(name, [{ name: 'id', type: 'int' }], [])).rejects.toThrow(message)
    await query('create things (id int, primary key (id)); insert things values id = 1')
    expect(await query('show records')).toEqual([['things']])
  })

  test('nor can a database', async () => {
    configure({ databasesPath: databasePath })
    await expect(query('create database __lock')).rejects.toThrow('Can\'t create "__lock"')
    await expect(query('create database if not exists __lock')).rejects.toThrow('Can\'t create "__lock"')
    expect(await query('show databases')).toEqual([[]])
  })

  test('a record made before this rule keeps working', async () => {
    await query('create things (id int, primary key (id))')
    await query('insert things values id = 1')
    writeFileSync(`${databasePath}__old.json`, JSON.stringify({ path: '__old', definition: [{ name: 'id', type: 'int' }], keys: [], entries: [] }))
    await query('create if not exists __old (id int)')
    await query('insert __old values id = 2')
    expect(await query('read __old')).toEqual([[{ id: 2 }]])
  })

  test('one underscore, or two further on, is fine', async () => {
    await query('create _things (_id int, primary key (_id)); create my__things (__id int, primary key (__id)); insert my__things values __id = 1')
    expect(await query('read my__things')).toEqual([[{ __id: 1 }]])
  })
})
