import { fieldDefinition } from '../definitions/field'
import { maxPrecision, maxScale } from '../../utilities/parseDecimal'

const between = (value: any, low: number, high: number): boolean => Number.isInteger(value) && value >= low && value <= high

/**
 * Refuse a decimal field with a size outside MySQL's limits.
 * @param field
 */
export const assertDecimalSize = ({ name, type, precision, scale }: fieldDefinition): void => {
  if (type !== 'decimal') {
    return
  }
  if (!between(precision, 1, maxPrecision) || !between(scale, 0, Math.min(maxScale, precision))) {
    throw new Error(`Field "${name}" can't be decimal(${precision}, ${scale}): it can have 1 to ${maxPrecision} digits, with up to ${maxScale} of them after the point`)
  }
}
