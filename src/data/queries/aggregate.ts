import { AggregateCall } from '../utilities/parsers/readCalls'
import { ConditionNode } from '../utilities/conditionTree'
import { compareAs, comparableTypes, exactTypes } from '../utilities/compareAs'
import { maxScale, readDecimal } from '../utilities/parseDecimal'
import { fieldDefinition } from '../introspect/definitions/field'
import { distinctRows, groupKey } from './groupBy'

/** A select's groups: what each is grouped by, the calls to work out for it, and which groups to keep. */
export type Aggregate = {
  // No fields: every row is one group
  group: string[]
  calls: AggregateCall[]
  having?: ConditionNode
}

type Field = fieldDefinition | undefined

const isOrdered = (type: string | undefined): boolean => type === 'enum' || comparableTypes.includes(type)
const isAdded = (type: string | undefined): boolean => ['int', 'number', 'boolean', ...exactTypes].includes(type)

/**
 * Refuse a call its field's type can't take, before any row is read.
 * @param call
 * @param field
 * @throws {Error} For a sum or avg of something that isn't a number, and a min or max of an array or an object.
 */
export const assertCallType = ({ call, property, written }: AggregateCall, field: Field): void => {
  const type = field?.type
  if ((call === 'sum' || call === 'avg') && !isAdded(type)) {
    throw new Error(`Can't work out ${written}: ${property} is ${type}, not a number` +
      (isOrdered(type) ? `. Use min(${property}), max(${property}) or count(${property})` : `. Use count(${property})`))
  }
  if ((call === 'min' || call === 'max') && !isOrdered(type)) {
    throw new Error(`Can't work out ${written}: ${property} is ${type}, which has no smallest or largest. Use count(${property})`)
  }
}

/**
 * The type a call's value compares by, in having and order by.
 * @param call
 * @param field
 */
export const callType = ({ call }: AggregateCall, field: Field): string | undefined => {
  if (call === 'min' || call === 'max') {
    return field?.type
  }
  return call !== 'count' && exactTypes.includes(field?.type) ? 'decimal' : 'number'
}

const power = (scale: number): bigint => BigInt('1' + '0'.repeat(scale))

/** A whole number of units as a decimal's text: 1250 at scale 2 is 12.50. */
const decimalText = (units: bigint, scale: number): string => {
  const digits = String(units < BigInt(0) ? -units : units).padStart(scale + 1, '0')
  const point = digits.length - scale
  return `${units < BigInt(0) ? '-' : ''}${digits.slice(0, point)}${scale ? `.${digits.slice(point)}` : ''}`
}

/**
 * Add up a decimal or bigint field by every digit. As in MySQL, a sum keeps the field's decimals and an average has four
 * more, rounded half away from zero.
 */
const exactTotal = (values: any[], average: boolean, scale: number): string => {
  const parts = values.map(readDecimal)
  const kept = Math.max(scale, ...parts.map(({ fraction }) => fraction.length))
  const total = parts.reduce((sum, { negative, whole, fraction }) => {
    const units = BigInt(whole + fraction.padEnd(kept, '0') || '0')
    return negative ? sum - units : sum + units
  }, BigInt(0))
  if (!average) {
    return decimalText(total, kept)
  }
  const shown = Math.max(kept, Math.min(kept + 4, maxScale))
  const count = BigInt(values.length)
  const size = (total < BigInt(0) ? -total : total) * power(shown - kept)
  const rounded = (size * BigInt(2) + count) / (count * BigInt(2))
  return decimalText(total < BigInt(0) ? -rounded : rounded, shown)
}

const total = (values: any[], { call, written }: AggregateCall, field: Field): number | string => {
  const exact = exactTypes.includes(field?.type)
  const bad = values.find(value => exact ? !readDecimal(value) : typeof value === 'object' || Number.isNaN(Number(compareAs(field?.type, value))))
  if (typeof bad !== 'undefined') {
    throw new Error(`Can't work out ${written}: one of the values isn't a number (${JSON.stringify(bad)})`)
  }
  if (exact) {
    return exactTotal(values, call === 'avg', field.scale ?? 0)
  }
  // True counts as 1, as in MySQL
  const sum = values.reduce((so, value) => so + Number(compareAs(field?.type, value)), 0)
  return call === 'avg' ? sum / values.length : sum
}

/**
 * One call's value for a group's rows. Null and missing values are left out, as in SQL; with nothing left, count is 0 and
 * the others are null.
 * @param rows
 * @param call
 * @param field - The field it's on.
 */
const callValue = (rows: Object[], call: AggregateCall, field: Field): any => {
  const { property } = call
  if (typeof property === 'undefined') {
    return rows.length
  }
  const known = rows.filter(row => Object.prototype.hasOwnProperty.call(row, property) && row[property] !== null)
  const values = (call.distinct ? distinctRows(known, [property]) : known).map(row => row[property])
  if (call.call === 'count') {
    return values.length
  }
  if (!values.length) {
    return null
  }
  if (call.call === 'sum' || call.call === 'avg') {
    return total(values, call, field)
  }
  // An enum by its listed order, as it sorts
  const order = (value: any): any => field?.type === 'enum' ? field.values.indexOf(value) : compareAs(field?.type, value)
  return values.reduce((best, value) =>
    (call.call === 'min' ? order(value) < order(best) : order(value) > order(best)) ? value : best)
}

/**
 * One row for each group, with the fields it's grouped by and each call's value under the call's name, in the order each
 * group first appears. Without fields to group by it's one row for all of them, even when there are none.
 * @param dataSet
 * @param aggregate
 * @param fields - The record's fields.
 */
export const aggregateRows = (dataSet: Object[], { group, calls }: Aggregate, fields: fieldDefinition[]): Object[] => {
  const groups = new Map<string, Object[]>()
  if (!group.length) {
    groups.set('', dataSet)
  } else {
    for (const row of dataSet) {
      const key = JSON.stringify(group.map(field => groupKey(row, field)))
      groups.has(key) ? groups.get(key).push(row) : groups.set(key, [row])
    }
  }
  const onField = calls.map(call => fields.find(({ name }) => name === call.property))
  return [...groups.values()].map(rows => {
    const shared = group.filter(field => Object.prototype.hasOwnProperty.call(rows[0], field)).map(field => [field, rows[0][field]])
    return Object.fromEntries([...shared, ...calls.map((call, index) => [call.name, callValue(rows, call, onField[index])])])
  })
}
