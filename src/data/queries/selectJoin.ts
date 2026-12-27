import { retrieveRecord } from '../utilities/retrieveRecord'
import { getConditionIndexedList } from '../utilities/getConditionIndexedList'
import { writtenName } from '../utilities/fieldNames'
import { exactNumber } from '../utilities/exactNumber'
import { exactTypes } from '../utilities/compareAs'
import { allOf, conditionsOf, requiredConditions } from '../utilities/conditionTree'
import { isKeyedType, joinKey } from '../utilities/joinKey'
import { groupRows } from '../utilities/rowLookup'
import { ParsedQuery } from '../utilities/parsers/parseQuery'
import { ParsedCondition } from '../utilities/parsers/findConditions'
import { finishSelect } from '../utilities/parsers/parseSelect'
import { showCalls } from '../utilities/parsers/readCalls'
import { JoinCondition, SelectTable } from '../utilities/parsers/readTables'
import { recordDefinition } from '../introspect/definitions/record'
import { fieldDefinition } from '../introspect/definitions/field'
import { aggregateRows, assertCallType, callType } from './aggregate'
import { distinctRows } from './groupBy'
import { limitOffset } from './limitOffset'
import { readEntity } from './readEntity'
import { selectFields } from './selectFields'
import { sortBy } from './sortBy'
import { treeTruth, whereTree } from './where'

type Row = { [field: string]: any }
type Table = SelectTable & { record: recordDefinition }
/** A field as the joined rows name it: `<table>.<field>`. */
type Field = fieldDefinition & { table: string, field: string }

const listed = (tables: Table[]): string =>
  tables.map(({ name, entity }) => name === entity ? name : `${name} (${entity})`).join(', ')

/**
 * The name the joined rows have for a field, `<table>.<field>`: a plain name belongs to the one record that has it.
 * @param property - As written.
 * @param tables
 * @param fields
 * @throws {Error} For a name no record has, one several have, and a record that isn't in the select.
 */
const fullName = (property: string, tables: Table[], fields: Field[]): string => {
  const has = (some: Table[]): string =>
    some.map(({ name, record }) => `${name} has ${record.definition.map(field => field.name).join(', ')}`).join('; ')
  const point = property.indexOf('.')
  if (point < 0) {
    const found = fields.filter(({ field }) => field === property)
    if (found.length > 1) {
      throw new Error(`"${property}" is in more than one record: write ${found.map(({ name }) => writtenName(name)).join(' or ')}`)
    }
    if (!found.length) {
      throw new Error(`Unknown field "${property}": ${has(tables)}`)
    }
    return found[0].name
  }
  const table = tables.find(({ name }) => name === property.slice(0, point))
  if (!table) {
    throw new Error(`"${property.slice(0, point)}" (in ${property}) isn't in this select, which has ${listed(tables)}`)
  }
  if (!fields.some(({ name }) => name === property)) {
    throw new Error(`Unknown field "${property}": ${has([table])}`)
  }
  return property
}

/** Give a condition or a sort clause the type of its field, so it compares by it (as runQuery does for one record). */
const typeBy = (clause, type: string | undefined, values?: string[]): void => {
  clause.type = type
  clause.values = type === 'enum' ? values : undefined
  if (clause.text) {
    clause.value = exactNumber(type, clause.text)
  }
}

/** The type two joined fields compare by: the one that keeps every digit, then a number, then the first one's. */
const sharedType = (a: string | undefined, b: string | undefined): string | undefined =>
  [a, b].find(type => exactTypes.includes(type)) ?? [a, b].find(type => type === 'int' || type === 'number') ?? a

/**
 * One record's rows, with only those that can matter when `where` says so: a condition every row has to meet narrows the
 * record it's on before the join, through its index when there is one. Not after a left join, where a row left out would
 * look like one without a match.
 */
const tableRows = async ({ entity, name, join, record }: Table, required: ParsedCondition[]): Promise<Row[]> => {
  const own = join === 'left' ? [] : required.filter(({ property }) => property.startsWith(`${name}.`))
  const where = allOf(own.map(condition => ({ ...condition, property: condition.property.slice(name.length + 1) })))
  const dataSet: { [entity: string]: Row[] } = { [entity]: [] }
  const resolved = new Set<string>()
  await getConditionIndexedList({ entity, where } as ParsedQuery, { [entity]: record }, dataSet, resolved)
  const rows = resolved.has(entity) ? dataSet[entity] : (await readEntity(entity, dataSet))[entity]
  return whereTree(rows, where).map(row =>
    Object.fromEntries(Object.entries(row).map(([field, value]) => [`${name}.${field}`, value])))
}

const flipped = { '>': '<', '<': '>', '>=': '<=', '<=': '>=' }

/**
 * Join one more record to the rows so far: a row for each match, and with left join also the rows without one, with null
 * in every field of the joined record.
 * @param rows
 * @param table
 * @param joining - The joined record's rows.
 * @param fields
 */
const joinTable = (rows: Row[], table: Table, joining: Row[], fields: Field[]): Row[] => {
  const typeOf = (property: string): string | undefined => fields.find(({ name }) => name === property)?.type
  const isJoining = (property: string): boolean => property.startsWith(`${table.name}.`)
  let key: { from: string, to: string, type: string | undefined } | undefined
  const rest: JoinCondition[] = []
  for (const condition of table.on) {
    if ('condition' in condition) {
      rest.push(condition)
      continue
    }
    // The joined record's field on the right, whichever way it's written
    const { a, comparator, b } = isJoining(condition.a) && !isJoining(condition.b)
      ? { a: condition.b, comparator: flipped[condition.comparator] ?? condition.comparator, b: condition.a }
      : condition
    const type = sharedType(typeOf(a), typeOf(b))
    // The first `=` between the two sides finds the matches by a lookup, and the rest are checked on those
    if (!key && comparator === '=' && isJoining(b) && !isJoining(a) && isKeyedType(type)) {
      key = { from: a, to: b, type }
    } else {
      rest.push({ a, comparator, b })
    }
  }
  const groups = key && groupRows(joining, key.to, key.type)
  const matches = (row: Row): boolean => rest.every(condition => 'condition' in condition
    ? treeTruth(row, condition.condition) === true
    : treeTruth(row, {
      property: condition.a,
      comparator: condition.comparator,
      value: row[condition.b] ?? null,
      type: sharedType(typeOf(condition.a), typeOf(condition.b))
    }) === true)
  const none = Object.fromEntries(fields.filter(({ table: name }) => name === table.name).map(({ name }) => [name, null]))
  return rows.flatMap(row => {
    const found = (key ? groups.get(joinKey(key.type, row[key.from])) ?? [] : joining)
      .map(other => ({ ...row, ...other }))
      .filter(matches)
    return !found.length && table.join === 'left' ? [{ ...row, ...none }] : found
  })
}

/**
 * What the result calls each selected field: its own name, as in SQL. `*` gives the first record's fields that way, and a
 * joined one's as `<table>.<field>` (as merge does), since most records have an _id.
 * @throws {Error} For two that would have the same name, where one would hide the other.
 */
const nameFields = (parsed: ParsedQuery, tables: Table[], fields: Field[]): void => {
  const all = !parsed.selectClauses.length
  const selected = all ? fields.map(({ name }) => ({ property: name, alias: undefined })) : parsed.selectClauses
  parsed.selectClauses = selected.map(({ property, alias }) => {
    const { field, table } = fields.find(({ name }) => name === property) ?? {}
    return { property, alias: alias ?? (all && table !== tables[0].name ? property : field) }
  })
  const names = parsed.selectClauses.map(({ alias }) => alias)
  const twice = names.findIndex((name, position) => names.indexOf(name) !== position)
  if (twice >= 0) {
    throw new Error(`Two of the selected fields are called "${names[twice]}": give one another name with as, ` +
      `like ${writtenName(parsed.selectClauses[twice].property)} as ${writtenName(`other_${names[twice].replace(/^_/, '')}`)}`)
  }
}

/** A row's own copy of its arrays and objects, which the join puts on every row that has the same match. */
const ownValues = (row: Row): Row => Object.fromEntries(Object.entries(row)
  .map(([name, value]) => [name, value !== null && typeof value === 'object' ? structuredClone(value) : value]))

/**
 * Run a select with joins. The records are joined into flat rows, one for each match, with every field as
 * `<table>.<field>`; where, group by, having, order by, distinct and limit then work on those as on any rows.
 * @param parsed - Its names aren't looked up yet (see parseSelect).
 */
export const selectJoin = async (parsed: ParsedQuery): Promise<Row[]> => {
  const { calls, distinct } = parsed.joined
  const tables: Table[] = []
  for (const table of parsed.joined.tables) {
    tables.push({ ...table, record: await retrieveRecord(table.entity) })
  }
  const fieldsOf = (some: Table[]): Field[] => some.flatMap(({ name, record }) =>
    record.definition.map(field => ({ ...field, name: `${name}.${field.name}`, table: name, field: field.name })))
  const fields = fieldsOf(tables)
  const fieldNamed = (property: string): Field | undefined => fields.find(({ name }) => name === property)

  // A join can only use the records before it, and its own
  tables.forEach((table, position) => {
    const known = tables.slice(0, position + 1)
    const full = (property: string): string => fullName(property, known, fieldsOf(known))
    table.on = table.on?.map(condition => {
      if (!('condition' in condition)) {
        return { ...condition, a: full(condition.a), b: full(condition.b) }
      }
      conditionsOf(condition.condition).forEach(each => {
        each.property = full(each.property)
        typeBy(each, fieldNamed(each.property).type)
      })
      return condition
    })
  })
  try {
    finishSelect(parsed, calls, distinct, property => fullName(property, tables, fields))
    calls.forEach(call => assertCallType(call, fieldNamed(call.property)))
  } catch (error) {
    throw new Error(showCalls((error as Error).message, calls))
  }
  nameFields(parsed, tables, fields)
  for (const clause of [...conditionsOf(parsed.where), ...conditionsOf(parsed.aggregate?.having), ...parsed.sortClauses]) {
    const call = calls.find(({ name }) => name === clause.property)
    const field = fieldNamed(call ? call.property : clause.property)
    typeBy(clause, call ? callType(call, field) : field?.type, field?.values)
  }

  const required = requiredConditions(parsed.where)
  let rows = await tableRows(tables[0], required)
  for (const table of tables.slice(1)) {
    rows = joinTable(rows, table, await tableRows(table, required), fields)
  }
  rows = whereTree(rows, parsed.where)
  if (parsed.aggregate) {
    rows = whereTree(aggregateRows(rows, parsed.aggregate, fields), parsed.aggregate.having)
  }
  rows = sortBy(rows, parsed.sortClauses)
  if (parsed.distinct) {
    rows = distinctRows(rows, parsed.distinct)
  }
  return (selectFields(limitOffset(rows, parsed.offset, parsed.limit), parsed.selectClauses) as Row[]).map(ownValues)
}
