const dateMatch: RegExp = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * A date as it is stored, `YYYY-MM-DD`, or undefined when the value isn't one: only that form is read, and only days
 * that exist (not 2024-02-30).
 * @param value
 */
export const parseDate = (value: any): string | undefined => {
  const found = typeof value === 'string' ? value.match(dateMatch) : null
  if (!found) {
    return undefined
  }
  // A day past the end of its month rolls over into the next one, so it no longer reads the same
  const day = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value) ? value : undefined
}
