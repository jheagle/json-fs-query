import { setUp } from 'test-filesystem'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { configure } from '../data/utilities/config'
import { query } from '../data/queries/query'
import { copyDatabase } from '../../test-data/copyDatabase'
import { callTool, createMcpServer, MAX_ROWS, READ_COMMANDS, tools } from './mcp'

const databasePath = 'mcp-database/'
setUp.setDefaults(databasePath)

beforeEach(
  () => setUp.beforeEach()
    .then(() => copyDatabase(databasePath))
    .then(() => configure({ databasePath }))
)

afterEach(setUp.afterEach)

/**
 * A real MCP client connected to the server in memory.
 * @param {Object} [options] The server's options
 * @returns {Promise<Client>}
 */
const connect = async (options = {}) => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await createMcpServer(options).connect(serverTransport)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(clientTransport)
  return client
}

const json = result => JSON.parse(result.content[0].text)

describe('jfsq mcp', () => {
  test('lists the three tools, read-only unless writes are allowed', async () => {
    const client = await connect()
    const { tools: listed } = await client.listTools()
    expect(listed.map(tool => tool.name)).toEqual(['list_records', 'describe_record', 'query', 'query_help'])
    expect(listed[2].description).toContain('read-only')
    expect(tools(true)[2].description).toContain('Writes (insert, update, delete, create, alter, drop) are allowed')
    expect(client.getInstructions()).toContain('list_records')
  })

  test('list_records gives every record with its fields', async () => {
    const client = await connect()
    const records = json(await client.callTool({ name: 'list_records', arguments: {} }))
    expect(Object.keys(records)).toEqual(['exercise_muscle', 'exercises', 'muscles', 'workouts'])
    expect(records.workouts).toMatchObject({ _id: 'string', exercise_id: 'string', date: 'string' })
    expect(records.muscles).toMatchObject({ name: 'string', alias: 'string?' })
  })

  test('describe_record gives fields, keys, the row count and samples', async () => {
    const client = await connect()
    const described = json(await client.callTool({ name: 'describe_record', arguments: { record: 'workouts', samples: 2 } }))
    expect(described.definition.map(field => field.name)).toContain('date')
    expect(described.keys.length).toBeGreaterThan(0)
    expect(described.rows).toBeGreaterThan(2)
    expect(described.samples).toHaveLength(2)
    const bad = await client.callTool({ name: 'describe_record', arguments: { record: '../etc' } })
    expect(bad.isError).toBe(true)
  })

  test('query runs reads and returns the rows', async () => {
    const client = await connect()
    const rows = json(await client.callTool({ name: 'query', arguments: { query: "read workouts where date = '2024-06-02'" } }))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every(row => row.date === '2024-06-02')).toBe(true)
    const two = json(await client.callTool({ name: 'query', arguments: { query: 'show records; read muscles' } }))
    expect(two).toHaveLength(2)
  })

  test('a read-only server refuses writes and changes nothing', async () => {
    const client = await connect()
    const [before] = await query('read muscles')
    const result = await client.callTool({ name: 'query', arguments: { query: "read muscles; insert muscles values name = 'calves'" } })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('read-only')
    expect(result.content[0].text).toContain('insert')
    const [after] = await query('read muscles')
    expect(after).toEqual(before)
  })

  test('a read-only server can suggest a schema', async () => {
    const client = await connect()
    const result = json(await client.callTool({ name: 'query', arguments: { query: 'infer schema muscles' } }))
    expect(result.create).toMatch(/^create muscles \(/)
  })

  test('with --allow-writes, query can change data', async () => {
    const client = await connect({ allowWrites: true })
    const [before] = await query('read muscles')
    const result = await client.callTool({ name: 'query', arguments: { query: "insert muscles values _id = 'calves', name = 'calves'" } })
    expect(result.content[0].text).not.toContain('read-only')
    expect(result.isError).toBeFalsy()
    const [after] = await query('read muscles')
    expect(after).toHaveLength(before.length + 1)
  })

  test('errors come back as tool errors the assistant can read', async () => {
    const client = await connect()
    const parse = await client.callTool({ name: 'query', arguments: { query: 'read workouts wher x' } })
    expect(parse.isError).toBe(true)
    expect(parse.content[0].text).toMatch(/Failed to interpret|Unexpected|Unrecognized/)
    const missing = await client.callTool({ name: 'query', arguments: { query: 'read nothing_here' } })
    expect(missing.isError).toBe(true)
    expect((await callTool('nope')).isError).toBe(true)
  })

  test('query_help gives the CLI help, and the description\'s join example runs', async () => {
    const client = await connect()
    const topics = (await client.callTool({ name: 'query_help', arguments: {} })).content[0].text
    expect(topics).toContain('join')
    const join = (await client.callTool({ name: 'query_help', arguments: { topic: 'join' } })).content[0].text
    expect(join).toContain('merge')
    expect((await client.callTool({ name: 'query_help', arguments: { topic: 'nope' } })).isError).toBe(true)
    const merged = await client.callTool({ name: 'query', arguments: { query: "read workouts merge workouts.exercise_id with exercises._id where exercises.name = 'Squat'" } })
    expect(merged.isError).toBeFalsy()
    expect(json(merged).length).toBeGreaterThan(0)
  })

  test('large results are cut to max_rows, saying how many there were', async () => {
    const [all] = await query('read workouts')
    const result = json(await callTool('query', { query: 'read workouts', max_rows: 2 }))
    expect(result.rows).toHaveLength(2)
    expect(result.total).toBe(all.length)
    expect(result.note).toContain(`first 2 of ${all.length}`)
    expect(MAX_ROWS).toBe(200)
    expect(READ_COMMANDS).toEqual(['read', 'show', 'describe', 'infer schema', 'show databases', 'begin', 'commit', 'rollback'])
    // The statements inside a transaction are still checked one by one
    expect((await callTool('query', { query: 'begin; drop workouts; commit' })).content[0].text).toContain('drop not run')
  })
})
