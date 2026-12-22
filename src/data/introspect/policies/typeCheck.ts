import { maxBigint, minBigint, parseBigint } from '../../utilities/parseBigint'
import { parseDate } from '../../utilities/parseDate'
import { defaultSize, fitDecimal, readDecimal } from '../../utilities/parseDecimal'
import { parseTimestamp } from '../../utilities/parseTimestamp'

/**
 * The type names typeCheck knows. The create statement accepts only these; create() accepts any name (see below).
 */
export const fieldTypes = ['string', 'int', 'number', 'decimal', 'bigint', 'boolean', 'date', 'timestamp', 'object', 'array']

/**
 * Validate (and where sensible, coerce) a value against a field's declared type. Runs only
 * against values being written by insertEntity/updateEntity - it never re-validates data already
 * on disk, so a field whose declared type doesn't match its already-stored values (which can
 * happen, since nothing enforced this before) is left alone until something actually updates it.
 * An unrecognized type name is treated as unconstrained rather than rejected, so a typo in a
 * schema's field type can't silently block every write to that field.
 *
 * A null is a real JSON null, kept as it is for a nullable field and rejected for any other, of
 * any type: it is never coerced, so a string field can't store the text "null" or an int field 0.
 * @param type
 * @param value
 * @param nullable - Whether the field may hold null (the field definition's `nullable`).
 * @param values - An enum field's allowed values (the field definition's `values`).
 * @param size - A decimal field's `precision` and `scale` (the field definition has them).
 */
export const typeCheck = (type: string = 'string', value: any = undefined, nullable: boolean = false, values: string[] = [], size: { precision?: number, scale?: number } = {}): any => {
  if (typeof value === 'undefined') {
    return value
  }
  if (value === null) {
    if (nullable) {
      return value
    }
    throw new Error('Value "null" is not allowed: the field is not nullable')
  }
  switch (type) {
    case 'string':
      return typeof value === 'string' ? value : String(value)
    case 'int': {
      const coerced = Number(value)
      if (Number.isNaN(coerced) || !Number.isInteger(coerced)) {
        throw new Error(`Value "${value}" is not a valid int`)
      }
      // Past Number.MAX_SAFE_INTEGER an int can't be held exactly: '9007199254740993' would be stored as ...992
      if (!Number.isSafeInteger(coerced)) {
        throw new Error(`Value "${value}" is too large for an int (the largest is ${Number.MAX_SAFE_INTEGER})`)
      }
      return coerced
    }
    case 'number': {
      // Any finite number, or text that reads as one (JFQ-19): a fraction is stored as the nearest double, as JSON holds
      // it. Only numbers and text: Number() would read blank text, booleans and [] as 0 or 1
      const readable = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      const coerced = Number(value)
      if (!readable || !Number.isFinite(coerced)) {
        throw new Error(`Value "${value}" is not a valid number`)
      }
      return coerced
    }
    case 'decimal': {
      // Kept as text, so every digit stays (JFQ-24): rounded and padded to the scale, as MySQL does
      const parts = readDecimal(value)
      if (!parts) {
        throw new Error(`Value "${value}" is not a valid decimal`)
      }
      const { precision, scale } = { ...defaultSize, ...size }
      const fitted = fitDecimal(parts, precision, scale)
      if (typeof fitted === 'undefined') {
        throw new Error(`Value "${value}" is too large for decimal(${precision}, ${scale}): it has room for ${precision - scale} digit(s) before the point`)
      }
      return fitted
    }
    case 'bigint': {
      const whole = parseBigint(value)
      if (typeof whole === 'undefined') {
        throw new Error(`Value "${value}" is not a valid bigint`)
      }
      // A number past Number.MAX_SAFE_INTEGER may already be rounded
      if (typeof value === 'number' && !Number.isSafeInteger(value)) {
        throw new Error(`Value "${value}" is too large to be exact as a number: give it as text or a BigInt`)
      }
      if (BigInt(whole) < minBigint || BigInt(whole) > maxBigint) {
        throw new Error(`Value "${value}" is out of range for a bigint (${minBigint} to ${maxBigint})`)
      }
      return whole
    }
    case 'boolean':
      if (typeof value === 'boolean') {
        return value
      }
      if (value === 'true') {
        return true
      }
      if (value === 'false') {
        return false
      }
      throw new Error(`Value "${value}" is not a valid boolean`)
    case 'date': {
      const day = parseDate(value)
      if (typeof day === 'undefined') {
        throw new Error(`Value "${value}" is not a valid date: use YYYY-MM-DD, such as 2024-06-02`)
      }
      return day
    }
    case 'timestamp': {
      const moment = parseTimestamp(value)
      if (typeof moment === 'undefined') {
        throw new Error(`Value "${value}" is not a valid timestamp: use ISO 8601 with an offset, such as 2024-06-02T10:00:00-04:00 or 2024-06-02T14:00:00Z`)
      }
      return moment
    }
    case 'object':
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`Value "${value}" is not a valid object`)
      }
      return value
    case 'array':
      if (!Array.isArray(value)) {
        throw new Error(`Value "${value}" is not a valid array`)
      }
      return value
    case 'enum':
      // One of the listed values, exactly (JFQ-22): MySQL strict mode rejects anything else
      if (typeof value !== 'string' || !values.includes(value)) {
        throw new Error(`Value "${value}" is not one of ${values.map(item => `'${item}'`).join(', ')}`)
      }
      return value
    default:
      return value
  }
}
