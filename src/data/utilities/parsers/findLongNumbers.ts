import { longNumberText } from './parseLiteralValue'

/** The text of each number that a JavaScript number may not hold exactly, by field (see longNumberText). */
export type LongNumbers = { [field: string]: string }

/**
 * The numbers in one row's assignments that may not be exact once read, as written. As with the values, a field given twice
 * keeps the last.
 * @param assignments - Matches with the field in group 1 and the literal's groups from 3.
 */
export const findLongNumbers = (assignments: Iterable<RegExpMatchArray>): LongNumbers => {
  const found: LongNumbers = {}
  for (const assignment of assignments) {
    const text = longNumberText(assignment, 3)
    if (text) {
      found[assignment[1]] = text
    } else {
      delete found[assignment[1]]
    }
  }
  return found
}
