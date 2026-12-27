import { findCommand, ParsedCommand, ParsedEntity } from './findCommand'
import { findInsertValues, ParsedInsertRow } from './findInsertValues'
import { findUpdateValues, ParsedUpdateValues } from './findUpdateValues'
import { LongNumbers } from './findLongNumbers'
import { findJoinEntity, ParsedJoinEntity } from './findJoinEntity'
import { findSelects, ParsedSelect } from './findSelects'
import { findConditions } from './findConditions'
import { allOf, ConditionNode } from '../conditionTree'
import { Aggregate } from '../../queries/aggregate'
import { findJoinClauses, ParsedJoinClause } from './findJoinClauses'
import { findMergeJoins, ParsedMergeJoin } from './findMergeJoins'
import { findSortClauses, ParsedSortClause } from './findSortClauses'
import { findGroupBy, ParsedGroupBy } from './findGroupBy'
import { findLimit, ParsedLimit } from './findLimit'
import { findOffset, ParsedOffset } from './findOffset'
import { maskNames, MaskedNames } from './maskNames'
import { maskArrays, maskStrings, unmaskStrings } from './maskStrings'
import { createMatch, parseCreate, ParsedCreate } from './parseCreate'
import { createTableMatch, parseCreateTable } from './parseCreateTable'
import { parseSchemaStatement, schemaStatementMatch } from './parseSchemaStatement'
import { alterMatch, alterTableMatch, parseAlter, parseAlterTable, ParsedAlter } from './parseAlter'
import { databaseStatementMatch, parseDatabaseStatement } from './parseDatabaseStatement'
import { parseTransactionStatement, transactionStatementMatch } from './parseTransactionStatement'
import { insertIntoMatch, parseInsertInto } from './parseInsertInto'
import { parseSelect, selectMatch } from './parseSelect'
import { SelectTable } from './readTables'
import { AggregateCall } from './readCalls'
import { ClauseSteps, leftoverError, readClauses } from './readClauses'
import { splitClauses } from './splitClauses'
import { sqlConditions } from './sqlConditions'
import { startsQueryMatch } from './startsQuery'

// Each clause's own step, and what its body must start with (for the error when it doesn't)
const clauseSteps: ClauseSteps = {
  values: { step: findInsertValues, expected: 'an assignment (field = value)' },
  set: { step: findUpdateValues, expected: 'an assignment (field = value)' },
  select: { step: findSelects, expected: 'a field' },
  on: { step: findJoinClauses, expected: 'a join condition (a.x = b.y)' },
  merge: { step: findMergeJoins, expected: 'a merge (a.x with b.y)' },
  where: { step: findConditions, expected: 'a condition', rewrite: sqlConditions },
  'group by': { step: findGroupBy, expected: 'a field' },
  sort: { step: findSortClauses, expected: 'a field' },
  limit: { step: findLimit, expected: 'a whole number' },
  offset: { step: findOffset, expected: 'a whole number' },
}

// SQL's `delete from <record>`; `delete from where a = 1` deletes from a record named from
const deleteFromMatch: RegExp = /^(\s*delete\s+)from\s+(?!where(?![a-z0-9_-]))(?=[a-z0-9_-])/i

export type ParsedQuery = {
  command: ParsedCommand | undefined
  entity: ParsedEntity | undefined
  joinEntity: ParsedJoinEntity | undefined
  selectClauses: ParsedSelect[]
  insertValues: ParsedInsertRow[]
  updateValues: ParsedUpdateValues
  // Per row, the numbers a JavaScript number may not hold exactly, as written; only when there are any
  longNumbers?: LongNumbers[]
  // The where clause as a tree (see ConditionNode); undefined when the query has none
  where: ConditionNode | undefined
  joinClauses: ParsedJoinClause[]
  mergeJoins: ParsedMergeJoin[]
  sortClauses: ParsedSortClause[]
  groupBy: ParsedGroupBy | undefined
  limit: ParsedLimit | undefined
  offset: ParsedOffset | undefined
  // Keep one row for each different set of values in these fields (an empty list: in the whole row), see distinctRows
  distinct?: string[]
  // A select's group by and its calls (count, sum...), see aggregateRows
  aggregate?: Aggregate
  // A select with joins: its records and calls. Its names are looked up when it runs (see selectJoin)
  joined?: { tables: SelectTable[], calls: AggregateCall[], distinct: boolean }
  create: ParsedCreate | undefined
  alter?: ParsedAlter
  ifNotExists?: boolean
  ifExists: boolean | undefined
}

/**
 * Break a query down into its components.
 * @param query - Its names in backticks already masked (see maskNames).
 * @param restore - Puts those names back, for the statements that compare names while they're read.
 */
const parseMasked = (query: string, restore: MaskedNames['restore']): ParsedQuery => {
  const parsedQuery: ParsedQuery = {
    command: undefined,
    entity: undefined,
    joinEntity: undefined,
    selectClauses: [],
    insertValues: [],
    updateValues: {},
    where: undefined,
    joinClauses: [],
    mergeJoins: [],
    sortClauses: [],
    groupBy: undefined,
    limit: undefined,
    offset: undefined,
    create: undefined,
    ifExists: undefined,
  }

  // No find* step may see inside a string or an array: each one becomes a placeholder holding its value
  query = maskArrays(maskStrings(query))

  if (transactionStatementMatch.test(query)) {
    return Object.assign(parsedQuery, parseTransactionStatement(query))
  }
  // Statements about databases (create / drop database, use, show databases) come first: they share their first words
  // with the record statements
  if (databaseStatementMatch.test(query)) {
    return Object.assign(parsedQuery, parseDatabaseStatement(query))
  }
  // A create statement has its own shape (a bracketed list of fields and keys), so it gets its own parser
  if (createMatch.test(query)) {
    const { entity, create } = createTableMatch.test(query) ? parseCreateTable(query, restore) : parseCreate(query, restore)
    return Object.assign(parsedQuery, { command: 'create', entity, create })
  }
  if (schemaStatementMatch.test(query)) {
    return Object.assign(parsedQuery, parseSchemaStatement(query))
  }
  // So does alter: one change to a record's fields
  if (alterMatch.test(query)) {
    const { entity, alter } = alterTableMatch.test(query) ? parseAlterTable(query) : parseAlter(query)
    return Object.assign(parsedQuery, { command: 'alter', entity, alter })
  }

  // SQL's own form of read
  if (selectMatch.test(query)) {
    return parseSelect(Object.assign(parsedQuery, { command: 'read', where: allOf([]) }), query, restore)
  }

  // SQL's own form of insert
  if (insertIntoMatch.test(query)) {
    return parseInsertInto(Object.assign(parsedQuery, { command: 'insert', where: allOf([]) }), query)
  }
  query = query.replace(deleteFromMatch, '$1')

  // Clauses come at most once each, in a fixed order (see clauseOrder); each step reads only its own clause's body
  const split = splitClauses(query)
  if (!split) {
    query = query.trim()
    if (startsQueryMatch.test(query)) {
      throw new Error(`Missing ; before: ${unmaskStrings(query, '\'')}`)
    }
    throw new Error(`Unrecognized query value: ${unmaskStrings(query, '\'')}`)
  }

  findJoinEntity(parsedQuery, findCommand(parsedQuery, split.head))
  parsedQuery.where = allOf([])
  if (split.leading) {
    throw leftoverError(split.leading, split.head)
  }
  readClauses(parsedQuery, split.clauses, clauseSteps)
  // `on` joins the record named after the queried one: without it there's nothing to join (this used to fail later,
  // reading a record with no name, as "Could not read .json")
  if ((parsedQuery.joinClauses || []).length && !parsedQuery.joinEntity) {
    throw new Error(`"on" needs the record to join, after the one read: ${parsedQuery.command} ${parsedQuery.entity}.<record> on ...`)
  }
  return parsedQuery
}

/**
 * Break a query down into its components.
 * @param query
 */
export const parseQuery = (query: string): ParsedQuery => {
  const { query: masked, restore, show } = maskNames(query)
  try {
    return restore(parseMasked(masked, restore))
  } catch (error) {
    throw new Error(show((error as Error).message))
  }
}
