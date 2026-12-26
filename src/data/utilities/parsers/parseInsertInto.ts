import { LongNumbers } from './findLongNumbers'
import { findInsertValues, ParsedInsertRow } from './findInsertValues'
import { arraySource, placeholderSource, unmaskStrings } from './maskStrings'
import { longNumberText, numberSource, parseLiteralValue } from './parseLiteralValue'
import { ParsedQuery } from './parseQuery'
import { leftoverError, readClauses } from './readClauses'
import { splitAfterHead } from './splitClauses'

/**
 * SQL's form of insert: `insert into <record>`. Not the native insert into a record named into
 * (`insert into values a = 1`).
 */
export const insertIntoMatch: RegExp = /^\s*insert\s+into\s+(?!values\s*\(?\s*[a-z0-9_-]+\s*=)[a-z0-9_-]/i

const headMatch: RegExp = /^\s*insert\s+into\s+([a-z0-9_-]+)\s*(?:\(([^()]*)\))?/i
const fieldMatch: RegExp = /^[a-z0-9_-]+$/i

// One value and the comma or bracket after it. The groups are parseLiteralValue's six, from 1, then default
const valueMatch: RegExp = new RegExp(
  `\\s*(?:${placeholderSource}|(${numberSource})|${arraySource}|(null)|(true)|(false)|(default))\\s*([,)])`, 'iy')
const rowStart: RegExp = /\s*\(/y
const nextRow: RegExp = /\s*,/y

/** Match a sticky expression at a place in the text. */
const matchAt = (expression: RegExp, text: string, index: number): RegExpExecArray | null => {
  expression.lastIndex = index
  return expression.exec(text)
}

const readFields = (list: string): string[] => {
  const fields = list.split(',').map(field => field.trim())
  const wrong = fields.find(field => !fieldMatch.test(field))
  if (typeof wrong !== 'undefined') {
    throw new Error(`The brackets after the record's name need its fields, with a comma between each two: (${unmaskStrings(list, '\'').trim()})`)
  }
  const twice = fields.find((field, index) => fields.indexOf(field) !== index)
  if (twice) {
    throw new Error(`"${twice}" is given twice in the list of fields`)
  }
  return fields
}

/**
 * Read a values clause body: one row or several, each a list of values in the fields' order (`(1, 'a'), (2, 'b')`). A
 * value given as `default` leaves its field out, so it gets its default (or a new id, if it's auto).
 * @param parsed
 * @param body
 * @param fields
 * @returns The rest of the body, after the last row.
 * @throws {Error} For something else than a value, or a row with more or fewer values than fields.
 */
const readRows = (parsed: ParsedQuery, body: string, fields: string[]): string => {
  const rows: ParsedInsertRow[] = []
  const longNumbers: LongNumbers[] = []
  let index = 0
  let start = matchAt(rowStart, body, index)
  while (start) {
    index += start[0].length
    const row: ParsedInsertRow = {}
    const long: LongNumbers = {}
    let count = 0
    let end = false
    while (!end) {
      const value = matchAt(valueMatch, body, index)
      if (!value) {
        const [found] = body.slice(index).match(/^\s*[^,)]*/)
        throw new Error(`Row ${rows.length + 1} needs a value for each field (text in quotes, a number, true, false, null, default, an array or an object), not "${unmaskStrings(found, '\'').trim()}"`)
      }
      const field = fields[count++]
      if (field && !value[7]) {
        row[field] = parseLiteralValue(value, 1)
        const text = longNumberText(value, 1)
        if (text) {
          long[field] = text
        }
      }
      index += value[0].length
      end = value[8] === ')'
    }
    if (count !== fields.length) {
      throw new Error(`Row ${rows.length + 1} has ${count} value${count > 1 ? 's' : ''} for ${fields.length} field${fields.length > 1 ? 's' : ''} (${fields.join(', ')})`)
    }
    rows.push(row)
    longNumbers.push(long)
    const comma = matchAt(nextRow, body, index)
    start = comma && matchAt(rowStart, body, index + comma[0].length)
    index += start ? comma[0].length : 0
  }
  parsed.insertValues = rows
  if (longNumbers.some(row => Object.keys(row).length)) {
    parsed.longNumbers = longNumbers
  }
  return body.slice(index).trim()
}

/**
 * Read SQL's insert: `insert into <record> (<fields>) values (<values>), ...`, or MySQL's
 * `insert into <record> set <field> = <value>, ...`. It runs as an insert.
 * @param parsed - An empty parsed query, to fill in.
 * @param query - Masked (see maskStrings).
 * @throws {Error} When the fields or values are missing, or don't match.
 */
export const parseInsertInto = (parsed: ParsedQuery, query: string): ParsedQuery => {
  const [head, entity, list] = query.match(headMatch)
  const example = `insert into ${entity} (a, b) values (1, 2)`
  const { leading, clauses } = splitAfterHead(query, 'insert', head, ['values', 'set'])
  if (leading) {
    throw leftoverError(leading, head.trim())
  }
  if (clauses.length !== 1) {
    throw new Error(`insert into needs ${clauses.length ? 'either values or set, not both' : 'values'}: ${example}`)
  }
  const isSet = clauses[0].keyword === 'set'
  if (isSet && typeof list !== 'undefined') {
    throw new Error(`set names the fields itself: insert into ${entity} set a = 1, or ${example}`)
  }
  if (!isSet && typeof list === 'undefined') {
    throw new Error(`insert into needs the names of the fields before values: ${example}`)
  }
  parsed.entity = entity
  const fields = isSet ? [] : readFields(list)
  readClauses(parsed, clauses, {
    values: { step: (query, body) => readRows(query, body, fields), expected: 'a row of values in brackets' },
    set: { step: findInsertValues, expected: 'an assignment (field = value)' }
  })
  return parsed
}
