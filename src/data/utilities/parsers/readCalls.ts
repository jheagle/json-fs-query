/** The functions that give one value for many rows. */
export const aggregateNames = ['count', 'sum', 'avg', 'min', 'max'] as const

/** One call in a select, `sum(points)` or `count(distinct status)`. */
export type AggregateCall = {
  // The name the call has in the clauses and on the grouped rows, in place of its text (see readCalls)
  name: string
  // As written, which is what the result calls it without an alias
  written: string
  call: typeof aggregateNames[number]
  // Undefined for count(*)
  property: string | undefined
  distinct: boolean
}

const callMatch: RegExp = new RegExp(`(?<![a-z0-9_.-])(${aggregateNames.join('|')})\\s*\\(([^()]*)\\)`, 'gi')
const argumentMatch: RegExp = /^(?:(distinct)\s+)?([a-z0-9._-]+)$/i

/**
 * Put a name in place of each call, so the clauses read it as they read a field: `having count(*) > 1` is a condition on
 * the call's name. The same call twice gets one name.
 * @param query - Masked (see maskStrings).
 * @param ownField - Writes a field without the record's own name in front.
 * @returns The query with the names in it, and the calls.
 * @throws {Error} For a call on something else than one field.
 */
export const readCalls = (query: string, ownField: (property: string) => string): { query: string, calls: AggregateCall[] } => {
  const calls: AggregateCall[] = []
  // A start no field in the query has
  let prefix = 'call'
  while (query.toLowerCase().includes(prefix)) {
    prefix += '_'
  }
  const named = query.replace(callMatch, (written, word, inside) => {
    const call = word.toLowerCase() as AggregateCall['call']
    const text = inside.trim()
    const found = text.match(argumentMatch)
    // count(1) counts the rows too, as in SQL
    const everyRow = call === 'count' && (text === '*' || /^\d+$/.test(text))
    if (!everyRow && (!found || /^\d+$/.test(found[2]))) {
      throw new Error(`${call}(...) needs one field${call === 'count' ? ', or * for every row' : ''}: ${call}(${call === 'count' ? '*' : 'points'})`)
    }
    const property = everyRow ? undefined : ownField(found[2])
    const distinct = !everyRow && Boolean(found[1])
    const same = calls.find(other => other.call === call && other.property === property && other.distinct === distinct)
    if (same) {
      return same.name
    }
    calls.push({ name: `${prefix}${calls.length}`, written, call, property, distinct })
    return calls[calls.length - 1].name
  })
  return { query: named, calls }
}

/**
 * A text with each call as it was written, for an error message.
 * @param text
 * @param calls
 */
export const showCalls = (text: string, calls: AggregateCall[]): string =>
  // Last first, so call1 isn't found in call10
  [...calls].reverse().reduce((shown, { name, written }) => shown.split(name).join(written), text)
