import { fieldProperties } from '../../introspect/definitions/field'
import { nameMatch, nameSource } from './nameMatch'
import { parseFieldItem, splitItems } from './parseCreate'
import { parseSqlField, withSqlNull } from './parseCreateTable'
import { unmaskStrings } from './maskStrings'
import { startsQueryMatch } from './startsQuery'

/**
 * One change to a record's fields (see alter):
 * - `add`: a new field, as create defines one
 * - `drop`: remove a field
 * - `rename`: give a field a new name
 * - `modify`: a field's new definition (the same name and type; optional, null and default can change)
 */
export type ParsedAlter =
  | { action: 'add', field: fieldProperties }
  | { action: 'drop', name: string }
  | { action: 'rename', name: string, to: string }
  | { action: 'modify', field: fieldProperties }

export type ParsedAlterQuery = {
  entity: string
  alter: ParsedAlter
}

export const alterMatch: RegExp = /^\s*alter(?![a-z0-9_-])/i

const headMatch: RegExp = new RegExp(`^\\s*alter\\s+(${nameSource})\\s+(add|drop|rename|modify)(?![a-z0-9_-])([\\s\\S]*)$`, 'i')
const renameMatch: RegExp = new RegExp(`^\\s*(${nameSource})\\s+to\\s+(${nameSource})\\s*$`, 'i')
const expected = 'Expected: alter <record> add <field> <type> ..., drop <field>, rename <field> to <name>, or modify <field> <type> ...'

const shown = (text: string): string => unmaskStrings(text.trim(), '\'')

/**
 * A field as create's field list writes one (`<name> <type> [optional] [null | not null] [default <value>] [auto]`).
 * @param text
 */
const fieldSpec = (text: string): fieldProperties => {
  const field = parseFieldItem(text.trim())
  if (!field) {
    throw new Error(`Expected a field (<name> <type> ...) in: ${shown(text)}`)
  }
  return field
}

/**
 * Read an alter statement (one change per statement; several statements in one query run in turn).
 * @param query - The statement, with its strings and arrays masked (see maskStrings).
 */
export const parseAlter = (query: string): ParsedAlterQuery => {
  const head = query.match(headMatch)
  if (!head) {
    throw new Error(expected)
  }
  const [, entity, actionWord, rest] = head
  if (entity === '__RECORDS') {
    throw new Error('__RECORDS is reserved for the list of records')
  }
  const action = actionWord.toLowerCase()
  if (startsQueryMatch.test(rest.trim()) && !/^\s*(add|drop|rename|modify)\b/i.test(rest)) {
    throw new Error(`Missing ; before: ${shown(rest)}`)
  }
  switch (action) {
    case 'add':
    case 'modify':
      return { entity, alter: { action, field: fieldSpec(rest) } }
    case 'drop': {
      const name = rest.trim()
      if (!nameMatch.test(name)) {
        throw new Error(`Expected: alter ${entity} drop <field>${name ? ` (got: ${shown(name)})` : ''}`)
      }
      return { entity, alter: { action, name } }
    }
    default: {
      const found = rest.match(renameMatch)
      if (!found) {
        throw new Error(`Expected: alter ${entity} rename <field> to <name>${rest.trim() ? ` (got: ${shown(rest)})` : ''}`)
      }
      return { entity, alter: { action: 'rename', name: found[1], to: found[2] } }
    }
  }
}

/**
 * SQL's form of alter: `alter table <record> <change>`. Not the native change to a record named table
 * (`alter table drop note`).
 */
export const alterTableMatch: RegExp = /^\s*alter\s+table\s+(?!(?:add|drop|rename|modify)(?![a-z0-9_-]))[a-z0-9_-]/i

const tableHeadMatch: RegExp = new RegExp(`^\\s*alter\\s+table\\s+(${nameSource})\\s+(add|drop|rename|modify|change)(?![a-z0-9_-])\\s*(column(?![a-z0-9_-]))?([\\s\\S]*)$`, 'i')
const tableExpected = 'Expected: alter table <record> add [column] <field> <type> ..., drop column <field>, rename column <field> to <name>, or modify <field> <type> ...'
const keyChange: RegExp = /^\s*(?:(?:constraint|index|key|check)\s+|(?:primary|foreign)\s+key(?![a-z0-9_-])|unique(?:\s+(?:key|index)(?![a-z0-9_-])|\s*\())/i
const placed: RegExp = /\s(?:first|after\s+[a-z0-9_-]+)\s*$/i

/** Whether there is a comma outside every bracket: SQL can make several changes in one alter table. */
const hasSeveral = (text: string): boolean => splitItems(text).length > 1

/**
 * Read SQL's alter: `alter table <record>`, then one change. A field is written as in `create table`, so it may hold null
 * unless it is `not null`.
 * @param query - The statement, with its strings and arrays masked (see maskStrings).
 */
export const parseAlterTable = (query: string): ParsedAlterQuery => {
  const head = query.match(tableHeadMatch)
  if (!head) {
    throw new Error(tableExpected)
  }
  const [, entity, actionWord, column, rest] = head
  const action = actionWord.toLowerCase()
  if (hasSeveral(rest)) {
    throw new Error('Each alter table makes one change: write one statement for each, separated by ;')
  }
  if (!column && keyChange.test(rest)) {
    throw new Error('alter table can\'t add or drop keys yet, only fields')
  }
  if (action === 'change') {
    throw new Error(`CHANGE isn't supported: write alter table ${entity} rename column <field> to <name>, then modify`)
  }
  if (action === 'rename' && !column) {
    throw new Error(`Expected: alter table ${entity} rename column <field> to <name> (a record can't be renamed yet)`)
  }
  if (action !== 'add' && action !== 'modify') {
    return parseAlter(`alter ${entity} ${action} ${rest}`)
  }
  if (entity === '__RECORDS') {
    throw new Error('__RECORDS is reserved for the list of records')
  }
  if (placed.test(rest)) {
    throw new Error('FIRST and AFTER aren\'t supported: a new field goes last')
  }
  const { field, keys, plain } = parseSqlField(rest.trim())
  if (keys.length) {
    throw new Error('alter table can\'t add or drop keys yet, only fields')
  }
  return { entity, alter: { action, field: plain ? withSqlNull(field) : field } }
}
