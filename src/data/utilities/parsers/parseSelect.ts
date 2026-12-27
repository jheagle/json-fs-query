import { findConditions } from './findConditions'
import { findGroupBy } from './findGroupBy'
import { findLimit } from './findLimit'
import { findOffset } from './findOffset'
import { findSelects } from './findSelects'
import { findSortClauses } from './findSortClauses'
import { ParsedQuery } from './parseQuery'
import { AggregateCall, aggregateNames, readCalls, showCalls } from './readCalls'
import { ClauseSteps, leftoverError, readClauses } from './readClauses'
import { readTables } from './readTables'
import { selectClauseOrder, splitAfterHead } from './splitClauses'
import { sqlConditions } from './sqlConditions'
import { MaskedNames } from './maskNames'
import { writtenName } from '../fieldNames'
import { ConditionNode, conditionsOf } from '../conditionTree'

/** SQL's form of read: `select ... from ...` (where the native form starts with `read`). */
export const selectMatch: RegExp = /^\s*select(?![a-z0-9_.-])/i

const headMatch: RegExp = /^\s*select(?![a-z0-9_.-])\s*(distinct(?![a-z0-9_.-]))?\s*([^]*?)\s*(?<![a-z0-9_.-])from\s+([a-z0-9_-]+)(?![a-z0-9_.-])/i
const clauseSteps: ClauseSteps = {
  where: { step: findConditions, expected: 'a condition', rewrite: sqlConditions },
  'group by': { step: findGroupBy, expected: 'a field' },
  // Read as another where, then moved to the groups (see parseSelect)
  having: {
    step: (parsed, body) => {
      const read = { where: undefined } as ParsedQuery
      const rest = findConditions(read, body, 'having')
      parsed.aggregate = { group: [], calls: [], having: read.where }
      return rest
    },
    expected: 'a condition',
    rewrite: sqlConditions
  },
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
 * The selected fields.
 * @param text - What's between select and from.
 * @returns No fields for `*`.
 * @throws {Error} When it isn't `*` or a list of fields.
 */
const readFields = (text: string): ParsedQuery['selectClauses'] => {
  if (text === '*') {
    return []
  }
  const every = text.match(/([a-z0-9_-]+)\.\*/i)
  if (every) {
    throw new Error(`"${every[0]}" isn't supported: name the fields to show, or use * for all of them`)
  }
  const call = text.match(/([a-z0-9_]+)\s*\(/i)
  if (call) {
    throw new Error(`${call[1].toLowerCase()}(...) isn't supported: select fields, ${aggregateNames.join(', ')}, or *`)
  }
  const parsed = { selectClauses: [] } as ParsedQuery
  const rest = findSelects(parsed, text)
  if (rest === text) {
    throw new Error('select needs the fields to show, or *: select title from tasks')
  }
  if (rest) {
    throw leftoverError(rest, `select ${text.slice(0, text.length - rest.length).trim()}`)
  }
  return parsed.selectClauses
}

/** The error for a field with no one value in a group, naming the ways out. */
const noOneValue = (shown: string[], group: string[], entity: string): Error => {
  const several = shown.length > 1
  const field = writtenName(shown[0])
  const list = shown.map(writtenName).join(', ')
  const oneOf = `show one value with min(${field}) or max(${field}), or leave ${several ? 'them' : 'it'} out of select`
  if (!group.length) {
    return new Error(`Can't show ${quoted(shown)} with a count or sum of every row: they can have different values in ${several ? 'them' : 'it'}. ` +
      `Add group by ${list} (after from ${entity}, and where), ${oneOf}`)
  }
  return new Error(`Can't show ${quoted(shown)}: rows with the same ${group.join(' and ')} can have different values in ${several ? 'them' : 'it'}. ` +
    `Add ${list} to group by, ${oneOf}`)
}

/**
 * Check that everything a grouped select shows, sorts and filters by has one value in each group.
 * @param parsed
 * @param group
 * @param calls
 * @throws {Error} Naming the fields that don't, and what to do instead.
 */
const assertOneValue = (parsed: ParsedQuery, group: string[], calls: AggregateCall[]): void => {
  const { entity, selectClauses, sortClauses } = parsed
  const without = (properties: string[]): string[] =>
    [...new Set(properties)].filter(property => !group.includes(property) && !calls.some(({ name }) => name === property))
  if (!selectClauses.length) {
    if (!group.length) {
      throw new Error('"having" needs group by, or a count or sum: use where to pick rows')
    }
    const example = `select ${group.map(writtenName).join(', ')} from ${entity} group by ${group.map(writtenName).join(', ')}`
    throw new Error(`Can't show every field (*) with group by: rows with the same ${group.join(' and ')} can have different values in the others. Select the grouped ones: ${example}`)
  }
  const shown = without(selectClauses.map(({ property }) => property))
  if (shown.length) {
    throw noOneValue(shown, group, entity)
  }
  const why = (fields: string[]): string => group.length
    ? `rows with the same ${group.join(' and ')} can have different values in ${fields.length > 1 ? 'them' : 'it'}`
    : 'there is one row for all of them'
  const ordered = without(sortClauses.map(({ property }) => property))
  if (ordered.length) {
    throw new Error(`Can't order by ${quoted(ordered)}: ${why(ordered)}. ` + (group.length
      ? `Order by ${group.map(writtenName).join(' or ')}, or add ${ordered.map(writtenName).join(', ')} to group by`
      : 'Leave out order by'))
  }
  const filtered = without(conditionsOf(parsed.aggregate.having).map(({ property }) => property))
  if (filtered.length) {
    throw new Error(`Can't use ${quoted(filtered)} in having, which picks groups: ${why(filtered)}. Use where to pick rows before they're grouped`)
  }
}

/**
 * Look up the names a select uses, and work out its groups.
 * @param parsed
 * @param calls
 * @param distinct
 * @param resolve - The name the rows have for a field, as written in the query.
 * @throws {Error} For a field that has no one value in a group, and a call where it can't be.
 */
export const finishSelect = (parsed: ParsedQuery, calls: AggregateCall[], distinct: boolean, resolve: (property: string) => string): void => {
  const isCall = (property: string): boolean => calls.some(({ name }) => name === property)
  const early = conditionsOf(parsed.where).find(({ property }) => isCall(property))
  if (early) {
    throw new Error(`Can't use ${early.property} in where, which picks rows before they're grouped. Use having: group by ... having ${early.property} > 1`)
  }
  const field = (property: string): string => isCall(property) ? property : resolve(property)
  calls.forEach(call => {
    call.property = call.property && resolve(call.property)
  })
  parsed.selectClauses = parsed.selectClauses.map(({ property, alias }) => ({ property: field(property), alias }))
  conditionsOf(parsed.where).forEach(condition => {
    condition.property = resolve(condition.property)
  })
  // As in SQL, group by, having and order by may name a field by the alias select gives it
  const named = (property: string): string =>
    parsed.selectClauses.find(({ alias }) => alias === property)?.property ?? field(property)
  parsed.sortClauses = parsed.sortClauses.map(sort => ({ ...sort, property: named(sort.property) }))
  const having: ConditionNode | undefined = parsed.aggregate?.having
  conditionsOf(having).forEach(condition => {
    condition.property = named(condition.property)
  })

  if (parsed.groupBy || calls.length || having) {
    const group = (parsed.groupBy ?? []).map(named)
    const grouped = group.find(isCall)
    if (grouped) {
      throw new Error(`Can't group by ${grouped}: it's worked out from the groups. Group by a field`)
    }
    parsed.aggregate = { group, calls, having }
    // One row for each group, not the read form's groups with their rows
    parsed.groupBy = undefined
    assertOneValue(parsed, group, calls)
  }
  // The result calls a call by its text, unless it has an alias
  parsed.selectClauses = parsed.selectClauses.map(({ property, alias }) =>
    ({ property, alias: alias ?? calls.find(({ name }) => name === property)?.written }))

  if (distinct) {
    const selected = parsed.selectClauses.map(({ property }) => property)
    const ordered = selected.length ? parsed.sortClauses.map(({ property }) => property).filter(name => !selected.includes(name)) : []
    if (ordered.length) {
      throw new Error(`Can't order by ${quoted(ordered)} with distinct: rows shown once can have different values in ${ordered.length > 1 ? 'them' : 'it'}. ` +
        `Add ${ordered.map(writtenName).join(', ')} to select`)
    }
    parsed.distinct = selected
  }
}

/** Read a select with its calls already named (see parseSelect). */
const readSelect = (parsed: ParsedQuery, query: string, found: AggregateCall[], restore: MaskedNames['restore']): ParsedQuery => {
  const head = query.match(headMatch)
  if (!head) {
    throw new Error('select needs from and the name of a record: select title from tasks')
  }
  const [start, distinct, fields, entity] = head
  const { leading, clauses } = splitAfterHead(query, 'select', start, selectClauseOrder)
  parsed.entity = entity
  parsed.selectClauses = readFields(fields)
  readClauses(parsed, clauses, clauseSteps)
  const position = [...(parsed.groupBy ?? []), ...parsed.sortClauses.map(({ property }) => property)].find(name => /^\d+$/.test(name))
  if (position) {
    throw new Error(`Name the field instead of its place (${position}) in select`)
  }
  const { tables, calls, ...read } = restore({ ...parsed, tables: readTables(entity, leading), calls: found })
  Object.assign(parsed, read)
  if (tables.length > 1) {
    // Which record a plain name belongs to depends on their fields, so its names wait until it runs
    parsed.joined = { tables, calls, distinct: Boolean(distinct) }
    return parsed
  }
  // `tasks.title`, or `t.title` with an alias, is title on the rows
  const own = [parsed.entity, tables[0].name]
  finishSelect(parsed, calls, Boolean(distinct), property => {
    const name = own.find(each => property.startsWith(`${each}.`))
    return name ? property.slice(name.length + 1) : property
  })
  return parsed
}

/**
 * Read a select statement: `select [distinct] <fields, count(*), sum(field)... or *> from <record> [as <name>]`, any
 * joins, then where, group by, having, order by, limit and offset. It runs as a read. With group by it gives one row for
 * each group, as SQL does, not the read form's groups with their rows.
 * @param parsed - An empty parsed query, to fill in.
 * @param query - Masked (see maskStrings).
 * @param restore - Puts back the names in backticks (see maskNames), before the select's names are compared.
 * @throws {Error} For anything SQL has that isn't supported yet, and for a field that has no one value in a group.
 */
export const parseSelect = (parsed: ParsedQuery, query: string, restore: MaskedNames['restore'] = read => read): ParsedQuery => {
  const { query: named, calls } = readCalls(query)
  try {
    return readSelect(parsed, named, calls, restore)
  } catch (error) {
    // The errors quote the query, where a call has its stand-in name
    throw new Error(showCalls((error as Error).message, calls))
  }
}
