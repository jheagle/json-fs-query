/**
 * `jfsq mcp`: a json-fs-query database as an MCP server (Model Context Protocol), so an assistant such as Claude Code
 * can look at its records and query them. It talks over stdio. Three tools:
 * - list_records: every record (table) with its fields
 * - describe_record: one record's fields, keys, row count and a few sample rows
 * - query: run json-fs-query queries; read-only (read, show, describe, infer schema) unless the server started with --allow-writes
 * - query_help: the query language's help (the same text as `/help` at the jfsq prompt)
 *
 * The MCP SDK (@modelcontextprotocol/sdk) is an optional peer dependency: it is loaded only here, so installing
 * json-fs-query for a static site doesn't pull it in.
 */
import { Command } from 'commander'
import { parser } from '../data/queries/parser'
import { query } from '../data/queries/query'
import { chooseDatabase, DatabaseOptions } from './chooseDatabase'
import { helpText } from './help'

export type McpOptions = DatabaseOptions & {
  allowWrites?: boolean
  maxRows?: number
}

/** Statements that change nothing themselves: what the query tool runs without --allow-writes. */
export const READ_COMMANDS: string[] = ['read', 'show', 'describe', 'infer schema', 'show databases', 'begin', 'commit', 'rollback']

/** The most rows a tool returns by default, so one query can't flood the assistant's context. */
export const MAX_ROWS = 200

type ToolResult = { content: Array<{ type: 'text', text: string }>, isError?: boolean }

const text = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] })
const failure = (message: string): ToolResult => ({ ...text(message), isError: true })

// A record's fields as name -> type, with '?' for optional ones: short enough to list every record at once
const fieldSummary = (definition: Array<{ name: string, type: string, optional?: boolean }>): Record<string, string> =>
  Object.fromEntries(definition.map(field => [field.name, `${field.type}${field.optional ? '?' : ''}`]))

/** The tools, as MCP lists them (JSON Schema inputs). */
export const tools = (allowWrites: boolean): Array<Record<string, unknown>> => [
  {
    name: 'list_records',
    description: 'List every record (table) in the json-fs-query database with its fields (name: type, ? for optional).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'describe_record',
    description: 'Describe one record: its fields, keys (primary, unique, foreign, indexes), how many rows it has, and a few sample rows.',
    inputSchema: {
      type: 'object',
      properties: {
        record: { type: 'string', description: 'The record name, from list_records.' },
        samples: { type: 'integer', minimum: 0, maximum: 20, description: 'How many sample rows (default 3).' }
      },
      required: ['record'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'query',
    description: 'Run json-fs-query queries (several separated by ;), e.g. "read workouts where date >= \'2025-01-01\' sort date desc limit 10" ' +
      'or "read workouts merge workouts.exercise_id with exercises._id where exercises.name = \'Squat\'". Plain SQL works too: select (with join and left join, aliases, count, sum, avg, min, max, group by and having), and on one record insert into (with the fields named), update and delete from, and create, alter and drop table, with one change in each; field names with spaces, or that are words of the language, go in backticks; everything else has its own syntax: see query_help. ' +
      (allowWrites
        ? 'Writes (insert, update, delete, create, alter, drop) are allowed on this server.'
        : 'This server is read-only: only read, show, describe and infer schema run.') +
      ` Each result returns at most ${MAX_ROWS} rows unless max_rows says otherwise.`,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The query or queries.' },
        max_rows: { type: 'integer', minimum: 1, maximum: 5000, description: `Rows to return per result (default ${MAX_ROWS}).` }
      },
      required: ['query'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: !allowWrites, destructiveHint: allowWrites }
  },
  {
    name: 'query_help',
    description: 'The query language\'s help: without a topic, the list of topics; with one (read, where, join, create, ...), its syntax and examples.',
    inputSchema: {
      type: 'object',
      properties: { topic: { type: 'string', description: 'A topic, e.g. read, where, join.' } },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  }
]

// Cut a result to its first rows, saying how many there were
const capped = (result: unknown, maxRows: number): unknown => Array.isArray(result) && result.length > maxRows
  ? { rows: result.slice(0, maxRows), total: result.length, note: `showing the first ${maxRows} of ${result.length} rows` }
  : result

/**
 * Run one tool call. Errors come back as tool errors (isError), so the assistant sees the message and can fix its query.
 * @param name The tool's name
 * @param args Its arguments
 * @param options allowWrites, maxRows
 * @returns {Promise<ToolResult>}
 */
export const callTool = async (name: string, args: Record<string, any> = {}, options: McpOptions = {}): Promise<ToolResult> => {
  const maxRows = options.maxRows ?? MAX_ROWS
  try {
    if (name === 'list_records') {
      const [records] = await query('show records')
      const definitions = await query((records as string[]).map(record => `describe ${record}`).join('; '))
      return text(Object.fromEntries((records as string[]).map((record, index) => [record, fieldSummary((definitions[index] as any).definition)])))
    }
    if (name === 'describe_record') {
      if (typeof args.record !== 'string' || !/^\w+$/.test(args.record)) return failure('record must be a record name from list_records')
      const samples = Math.min(Math.max(Number.isInteger(args.samples) ? args.samples : 3, 0), 20)
      const [described, rows] = await query(`describe ${args.record}; read ${args.record}`)
      return text({ ...(described as object), rows: (rows as unknown[]).length, samples: (rows as unknown[]).slice(0, samples) })
    }
    if (name === 'query') {
      if (typeof args.query !== 'string' || !args.query.trim()) return failure('query must be a non-empty string')
      if (!options.allowWrites) {
        const writes = parser(args.query).map(parsed => parsed.command).filter(command => !READ_COMMANDS.includes(command))
        if (writes.length) return failure(`This server is read-only (start it with --allow-writes to change data): ${[...new Set(writes)].join(', ')} not run`)
      }
      const rowsPerResult = Number.isInteger(args.max_rows) ? Math.min(Math.max(args.max_rows, 1), 5000) : maxRows
      const results = await query(args.query)
      return text(results.length === 1 ? capped(results[0], rowsPerResult) : results.map(result => capped(result, rowsPerResult)))
    }
    if (name === 'query_help') return text(helpText(typeof args.topic === 'string' ? args.topic : ''))
    return failure(`Unknown tool: ${name}`)
  } catch (error) {
    return failure((error as Error).message)
  }
}

/**
 * The MCP server for the database json-fs-query is configured with. Not connected: connect it to a transport
 * (stdio for `jfsq mcp`, in memory for tests).
 * @param options allowWrites, maxRows
 * @returns The SDK's Server
 */
export const createMcpServer = (options: McpOptions = {}): any => {
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js')
  const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js')
  const { version } = require('../../package.json')
  const server = new Server(
    { name: 'json-fs-query', version },
    {
      capabilities: { tools: {} },
      instructions: 'A json-fs-query database: JSON records with a schema, queried with a SQL-like language (read, where, join, sort, group, limit). ' +
        'Start with list_records, then describe_record for the fields and keys, then query (query_help has the syntax: it is not SQL).'
    }
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools(Boolean(options.allowWrites)) }))
  server.setRequestHandler(CallToolRequestSchema, async (request: any) =>
    callTool(request.params.name, request.params.arguments, options))
  return server
}

/**
 * `jfsq mcp [options]`: choose the database, then serve it over stdio until the client closes.
 * @param argv The arguments after `mcp`
 * @returns {Promise<void>}
 */
export const runMcp = async (argv: string[]): Promise<void> => {
  const options: McpOptions = new Command()
    .name('jfsq mcp')
    .description('Serve a json-fs-query database over MCP (stdio), for assistants like Claude Code. Needs @modelcontextprotocol/sdk installed.')
    .option('-d, --database <path>', 'the database folder (default database/); with --databases, the name of a database in that folder')
    .option('--databases <folder>', 'a folder holding several databases')
    .option('--allow-writes', 'let the query tool change data (insert, update, delete, create, alter, drop); read-only without it')
    .helpOption('-h, --help', 'print this help')
    .addHelpText('after', `
Add it to Claude Code:
  claude mcp add workouts -- npx jfsq mcp -d /path/to/database`)
    .parse(argv, { from: 'user' })
    .opts()
  try {
    require.resolve('@modelcontextprotocol/sdk/server/index.js')
  } catch {
    throw new Error('jfsq mcp needs the MCP SDK: npm install @modelcontextprotocol/sdk')
  }
  await chooseDatabase(options)
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
  // stdout carries the protocol: anything else goes to stderr
  await createMcpServer(options).connect(new StdioServerTransport())
}
