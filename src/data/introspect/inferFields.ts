import { describeObjectMap } from 'shapeprint'
import { field, fieldDefinition } from './definitions/field'
import { typeCheck } from './policies/typeCheck'
import { fieldNameProblem } from '../utilities/fieldNames'

/** A field no type was suggested for, and why. */
export type unclearField = { name: string, reason: string }

export type inferredFields = { definition: fieldDefinition[], unclear: unclearField[] }

type suggestion = { type: string, values?: string[] }

/**
 * The types to try for a field's values, the most exact first; none when no type holds them all.
 * @param values - The field's values, without nulls.
 */
const suggestTypes = (values: any[]): suggestion[] => {
  const [{ details: [{ type: found, summary, arrayReference, objectReferences, empty }] }] = describeObjectMap(values)
  if (found.includes('object')) {
    const isArray = arrayReference !== null || empty.includes('array')
    const isObject = objectReferences.length > 0 || empty.includes('object')
    return found.length > 1 || (isArray && isObject) ? [] : [{ type: isArray ? 'array' : 'object' }]
  }
  if (found.length > 1) {
    return [{ type: 'string' }]
  }
  switch (found[0]) {
    case 'number':
      return [...(summary?.integer ? [{ type: 'int' }] : []), { type: 'number' }]
    case 'boolean':
      return [{ type: 'boolean' }]
    default:
      return [
        ...(['date', 'timestamp'].includes(summary?.format) ? [{ type: summary.format }] : []),
        // One value everywhere says nothing about the others the field may take
        ...(summary?.values?.length > 1 ? [{ type: 'enum', values: summary.values }] : []),
        { type: 'string' }
      ]
  }
}

/**
 * Whether a field of this type takes every value.
 * @param suggested
 * @param values
 */
const takesAll = ({ type, values: allowed }: suggestion, values: any[]): boolean => {
  try {
    values.forEach(value => typeCheck(type, value, false, allowed))
    return true
  } catch (error) {
    return false
  }
}

/**
 * Suggest field definitions that a record's rows fit (JFQ-17), from their values: a type, `optional` for a field some rows
 * don't have, and `nullable` for one that is null in some. Text with a few values (two or more) that repeat is an enum. Decimals and bigints
 * are stored as text, so they are suggested as string.
 * @param rows
 */
export const inferFields = (rows: Object[]): inferredFields => {
  const columns: Map<string, any[]> = new Map()
  for (const row of rows) {
    for (const [name, value] of Object.entries(row)) {
      if (!columns.has(name)) {
        columns.set(name, [])
      }
      columns.get(name).push(value)
    }
  }
  const definition: fieldDefinition[] = []
  const unclear: unclearField[] = []
  for (const [name, all] of columns) {
    const values = all.filter(value => value !== null)
    const suggested = values.length ? suggestTypes(values).find(one => takesAll(one, values)) : undefined
    if (fieldNameProblem(name)) {
      unclear.push({ name, reason: `its name can't be used in a query: ${fieldNameProblem(name)}` })
    } else if (!values.length) {
      unclear.push({ name, reason: 'it is null in every row that has it' })
    } else if (!suggested) {
      unclear.push({ name, reason: 'no one type fits: some values are objects or arrays and others are not the same' })
    } else {
      definition.push(field({ name, ...suggested, optional: all.length < rows.length, nullable: values.length < all.length }))
    }
  }
  return { definition, unclear }
}
