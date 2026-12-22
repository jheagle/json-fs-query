import { defaultSize } from '../../utilities/parseDecimal'

export type fieldName = string

export type fieldDefinition = {
  name: fieldName
  type: string
  optional: boolean
  nullable?: boolean
  default?: any
  autoGenerate: boolean
  values?: string[]
  precision?: number
  scale?: number
}

export type fieldProperties = {
  name?: string
  type?: string
  optional?: boolean
  nullable?: boolean
  useDefault?: boolean
  defaultValue?: any
  autoGenerate?: boolean
  values?: string[]
  precision?: number
  scale?: number
}

/**
 * Generate a field for a record. `nullable` is only stored when true (like `default`), so fields
 * that never mention it, and schemas written before it existed, stay exactly as they were.
 * @param properties
 * @param properties.name
 * @param properties.type
 * @param properties.optional
 * @param properties.nullable
 * @param properties.useDefault
 * @param properties.defaultValue
 * @param properties.autoGenerate
 * @param properties.values - An enum's allowed values, in their sort order; stored only for an enum.
 * @param properties.precision - How many digits a decimal has in all (10 by default); stored only for a decimal.
 * @param properties.scale - How many of them are after the point (0 by default); stored only for a decimal.
 */
export const field = ({
  name = '',
  type = 'string',
  optional = false,
  nullable = false,
  useDefault = false,
  defaultValue = '',
  autoGenerate = false,
  values = undefined,
  precision = defaultSize.precision,
  scale = defaultSize.scale
}: fieldProperties = {}): fieldDefinition => {
  const returnField = {
    name,
    type,
    optional,
    autoGenerate,
  }
  if (nullable) {
    returnField['nullable'] = true
  }
  if (useDefault) {
    returnField['default'] = defaultValue
  }
  if (type === 'enum') {
    returnField['values'] = values
  }
  if (type === 'decimal') {
    returnField['precision'] = precision
    returnField['scale'] = scale
  }
  return returnField
}
