import { ConditionNode } from '../conditionTree'
import { findConditions } from './findConditions'
import { ParsedQuery } from './parseQuery'
import { leftoverError } from './readClauses'
import { sqlConditions } from './sqlConditions'

/** One condition in a join's on: two fields, or a field and a value. */
export type JoinCondition = { a: string, comparator: string, b: string } | { condition: ConditionNode }

/** A record in a select's from, and how it joins the ones before it (the first one doesn't). */
export type SelectTable = {
  entity: string
  // What the query calls it: its alias, or else its own name
  name: string
  join?: 'inner' | 'left'
  on?: JoinCondition[]
}

const word = '[a-z0-9_-]+'
const joinWords: RegExp = /(?<![a-z0-9_.-])(?:(inner|left|right|full|cross|natural)\s+(outer\s+)?)?join(?![a-z0-9_.-])/gi
const aliasMatch: RegExp = new RegExp(`^(?:(?:as\\s+)?(${word}))?$`, 'i')
const joinedMatch: RegExp = new RegExp(`^(${word})(?:\\s+as\\s+(${word})|\\s+(?!on\\s|as\\s)(${word}))?\\s+on\\s+([^]+)$`, 'i')
const fieldSource = '(?!(?:null|true|false)$)(?=[a-z0-9_.-]*[a-z_])[a-z0-9_-]+(?:\\.[a-z0-9_-]+)?'
const fieldsMatch: RegExp = new RegExp(`^(${fieldSource})\\s+(=|<>|!=|>=|<=|>|<)\\s+(${fieldSource})$`, 'i')

/**
 * Read the conditions after a join's on, each joined to the next with `and`.
 * @param body
 * @throws {Error} For `or` or brackets, and anything that isn't a condition.
 */
const readOn = (body: string): JoinCondition[] => {
  // As some tools write it: on (a.x = b.y)
  const text = sqlConditions(body.replace(/^\(([^()]*)\)$/, '$1'))
  if (/(?:^|\s)(?:or|\(|\))(?:\s|$)/i.test(text)) {
    throw new Error('"on" takes conditions joined with and: put or and brackets in where')
  }
  return text.split(/\s+and\s+/i).map(term => {
    const fields = term.match(fieldsMatch)
    if (fields) {
      return { a: fields[1], comparator: fields[2], b: fields[3] }
    }
    const read = { where: undefined } as ParsedQuery
    const rest = findConditions(read, term, 'on')
    if (rest) {
      throw leftoverError(rest, `on ${term.slice(0, term.length - rest.length).trim()}`)
    }
    return { condition: read.where }
  })
}

/**
 * Read what follows a select's first record, up to where: its alias, and the records it joins.
 * @param entity - The first record.
 * @param text - Masked (see maskStrings).
 * @returns The records, the first one included.
 * @throws {Error} For a join SQL has that isn't supported, one with no on, and a name used twice.
 */
export const readTables = (entity: string, text: string): SelectTable[] => {
  const joins = [...text.matchAll(joinWords)]
  const first = text.slice(0, joins[0]?.index ?? text.length).trim()
  if (first.startsWith(',')) {
    throw new Error(`Join the records with join and on: from ${entity} join <record> on ${entity}.<field> = <record>.<field>`)
  }
  const alias = first.match(aliasMatch)
  if (!alias) {
    throw leftoverError(first, `from ${entity}`)
  }
  const tables: SelectTable[] = [{ entity, name: alias[1] ?? entity }]
  joins.forEach((found, position) => {
    const kind = found[1]?.toLowerCase() ?? 'inner'
    if (kind !== 'inner' && kind !== 'left') {
      throw new Error(`"${kind} join" isn't supported: use join or left join` +
        (kind === 'right' ? ', with the records the other way around' : ''))
    }
    const body = text.slice(found.index + found[0].length, joins[position + 1]?.index ?? text.length).trim()
    const joined = body.match(joinedMatch)
    if (!joined) {
      const name = body.match(new RegExp(`^${word}`, 'i'))?.[0] ?? '<record>'
      throw new Error(`"join ${name}" needs on, with the fields that match: join ${name} on ${tables[0].name}.<field> = ${name}.<field>`)
    }
    const name = joined[2] ?? joined[3] ?? joined[1]
    if (tables.some(table => table.name === name)) {
      throw new Error(`"${name}" is in from twice: give one another name, as in join ${joined[1]} as other on ...`)
    }
    tables.push({ entity: joined[1], name, join: kind, on: readOn(joined[4].trim()) })
  })
  return tables
}
