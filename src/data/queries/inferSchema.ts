import { inferFields, inferredFields } from '../introspect/inferFields'
import { fieldDefinition } from '../introspect/definitions/field'
import { recordExists } from '../utilities/recordExists'
import { retrieveRecords } from '../utilities/retrieveRecords'
import { writtenName } from '../utilities/fieldNames'
import { quote } from './quote'

export type inferredSchema = inferredFields & { create: string }

const fieldText = ({ name, type, values, optional, nullable }: fieldDefinition): string =>
  [writtenName(name), type === 'enum' ? `enum(${values.map(value => quote(value)).join(', ')})` : type, optional && 'optional', nullable && 'null']
    .filter(Boolean)
    .join(' ')

/**
 * Run a parsed infer schema statement: fields that the record's rows fit, whatever its own definition says, and the
 * same as a create statement (without keys, which the rows can't tell). Changes nothing.
 * @param entity
 * @throws {Error} If the record doesn't exist, or has no rows.
 */
export const inferSchema = async (entity: string): Promise<inferredSchema> => {
  if (!recordExists(entity)) {
    throw new Error(`Record "${entity}" doesn't exist`)
  }
  const rows = await retrieveRecords(entity)
  if (!rows.length) {
    throw new Error(`Record "${entity}" has no rows to infer a schema from`)
  }
  const { definition, unclear } = inferFields(rows)
  return { definition, unclear, create: `create ${writtenName(entity)} (${definition.map(fieldText).join(', ')})` }
}
