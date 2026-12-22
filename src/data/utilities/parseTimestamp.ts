import { parseDate } from './parseDate'

// Seconds and their fraction are optional; the offset isn't: without one the text doesn't say which moment it means
const timestampMatch: RegExp = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/

/**
 * A moment as it is stored, ISO 8601 in UTC with milliseconds (`2024-06-02T14:00:00.000Z`), so that text order is time
 * order; or undefined when the value isn't one. Reads ISO text with an offset (`2024-06-02T10:00:00-04:00`, or `Z`).
 * Anything finer than a millisecond is dropped.
 * @param value
 */
export const parseTimestamp = (value: any): string | undefined => {
  const found = typeof value === 'string' ? value.match(timestampMatch) : null
  if (!found || !parseDate(found[1])) {
    return undefined
  }
  const [, day, time, offset] = found
  const moment = new Date(`${day}T${time}${offset.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`)
  const text = moment.toISOString()
  // An offset can move a moment outside the years 0000 to 9999, which ISO writes longer (and would sort wrongly)
  return text.length === '2024-06-02T14:00:00.000Z'.length ? text : undefined
}
