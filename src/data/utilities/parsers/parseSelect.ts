import { findConditions } from './findConditions'
import { findGroupBy } from './findGroupBy'
import { findLimit } from './findLimit'
import { findOffset } from './findOffset'
import { findSelects } from './findSelects'
import { findSortClauses } from './findSortClauses'
import { ParsedQuery } from './parseQuery'
import { ClauseSteps, leftoverError, readClauses } from './readClauses'
import { selectClauseOrder, splitAfterHead } from './splitClauses'
import { sqlConditions } from './sqlConditions'

/** SQL's form of read: `select ... from ...` (where the native form starts with `read`). */
export const selectMatch: RegExp = /^\s*select(?![a-z0-9_.-])/i

const headMatch: RegExp = /^\s*select(?![a-z0-9_.-])\s*(distinct(?![a-z0-9_.-]))?\s*([^]*?)\s*(?<![a-z0-9_.-])from\s+([a-z0-9_-]+)(?![a-z0-9_.-])/i
// After the record: `join`, `inner join`, `as t left outer join`; not a field named join in a clause
const joinMatch: RegExp = /^\s*(?:(?!(?:where|group|order|limit|offset)\s)[a-z0-9_-]+\s+)*join(?![a-z0-9_.-])/i

const clauseSteps: ClauseSteps = {
  where: {
    step: (parsed, body) => findConditions(parsed, sqlConditions(body)),
    expected: 'a condition'
  },
  'group by': { step: findGroupBy, expected: 'a field' },
  'order by': { step: findSortClauses, expected: 'a field' },
  limit: {
    // MySQL's `limit 20, 10` too: skip 20, then 10 rows
    step: (parsed, body) => {
      const pair = body.match(/^(\d+)\s*,\s*(?=\d)/)
      if (pair) {
        parsed.offset = parseInt(pair[1])
      }
      return findLimit(parsed, pair ? body.slice(pair[0].length) : body)
    },
    expected: 'a whole number'
  },
  offset: {
    step: (parsed, body) => {
      if (typeof parsed.offset !== 'undefined') {
        throw new Error('The offset is given twice: use limit 20, 10 or limit 10 offset 20')
      }
      return findOffset(parsed, body)
    },
    expected: 'a whole number'
  }
}

const quoted = (fields: string[]): string => fields.map(field => `"${field}"`).join(', ')

/**
 * The selected fields. A field written with the record's own name (`tasks.title`) is named without it in the rows, as in
 * SQL.
 * @param text - What's between select and from.
 * @param entity
 * @returns No fields for `*`.
 * @throws {Error} When it isn't `*` or a list of fields.
 */
const readFields = (text: string, entity: string): ParsedQuery['selectClauses'] => {
  if (text === '*') {
    return []
  }
  const call = text.match(/([a-z0-9_]+)\s*\(/i)
  if (call) {
    throw new Error(`${call[1].toLowerCase()}(...) isn't supported yet: select fields, or *`)
  }
  const parsed = { selectClauses: [] } as ParsedQuery
  const rest = findSelects(parsed, text)
  if (rest === text) {
    throw new Error('select needs the fields to show, or *: select title from tasks')
  }
  if (rest) {
    throw leftoverError(rest, `select ${text.slice(0, text.length - rest.length).trim()}`)
  }
  return parsed.selectClauses.map(({ property, alias }) => ({ property: ownField(property, entity), alias }))
}

const ownField = (property: string, entity: string): string =>
  property.startsWith(`${entity}.`) ? property.slice(entity.length + 1) : property

/**
 * Read a select statement: `select [distinct] <fields or *> from <record>`, then where, group by, order by, limit and
 * offset. It runs as a read. With group by it gives one row for each group, as SQL does, not the read form's groups with
 * their rows.
 * @param parsed - An empty parsed query, to fill in.
 * @param query - Masked (see maskStrings).
 * @throws {Error} For anything SQL has that isn't supported yet, and for a field that has no one value in a group.
 */
export const parseSelect = (parsed: ParsedQuery, query: string): ParsedQuery => {
  const head = query.match(headMatch)
  if (!head) {
    throw new Error('select needs from and the name of a record: select title from tasks')
  }
  const [start, distinct, fields, entity] = head
  if (joinMatch.test(query.slice(start.length))) {
    throw new Error(`"join" isn't supported in a select yet: use read ${entity}.<record> on ...`)
  }
  const { leading, clauses } = splitAfterHead(query, 'select', start, selectClauseOrder)
  if (leading) {
    throw leftoverError(leading, start.trim())
  }
  parsed.entity = entity
  parsed.selectClauses = readFields(fields, entity)
  readClauses(parsed, clauses, clauseSteps)

  // As in SQL, group by and order by may name a field by the alias select gives it
  const named = (property: string): string =>
    parsed.selectClauses.find(({ alias }) => alias === property)?.property ?? ownField(property, entity)
  const position = [...(parsed.groupBy ?? []), ...parsed.sortClauses.map(({ property }) => property)].find(name => /^\d+$/.test(name))
  if (position) {
    throw new Error(`Name the field instead of its place (${position}) in select`)
  }
  parsed.sortClauses = parsed.sortClauses.map(sort => ({ ...sort, property: named(sort.property) }))
  const group = parsed.groupBy?.map(named)
  const selected = parsed.selectClauses.map(({ property }) => property)
  const sorted = parsed.sortClauses.map(({ property }) => property)
  // One row for each group, not the groups themselves: that's distinct's work
  parsed.groupBy = undefined

  if (group) {
    const example = `select ${group.join(', ')} from ${entity} group by ${group.join(', ')}`
    const why = `rows with the same ${group.join(' and ')} can have different values in it`
    if (!selected.length) {
      throw new Error(`Can't show every field (*) with group by: ${why.replace(' in it', ' in the others')}. Select the grouped ones: ${example}`)
    }
    const shown = selected.filter(field => !group.includes(field))
    if (shown.length) {
      throw new Error(`Can't show ${quoted(shown)}: ${why.replace('in it', shown.length > 1 ? 'in them' : 'in it')}. ` +
        `Add ${shown.join(', ')} to group by, or leave ${shown.length > 1 ? 'them' : 'it'} out of select`)
    }
    const ordered = sorted.filter(field => !group.includes(field))
    if (ordered.length) {
      throw new Error(`Can't order by ${quoted(ordered)}: ${why.replace('in it', ordered.length > 1 ? 'in them' : 'in it')}. ` +
        `Order by ${group.join(' or ')}, or add ${ordered.join(', ')} to group by`)
    }
    parsed.distinct = group
  }
  if (distinct) {
    const ordered = selected.length ? sorted.filter(field => !selected.includes(field)) : []
    if (ordered.length) {
      throw new Error(`Can't order by ${quoted(ordered)} with distinct: rows shown once can have different values in ${ordered.length > 1 ? 'them' : 'it'}. ` +
        `Add ${ordered.join(', ')} to select`)
    }
    parsed.distinct = selected
  }
  return parsed
}
