import { exactTypes } from './compareAs'
import { parseNumber } from './parsers/parseLiteralValue'

/**
 * A number that a JavaScript number may not hold exactly, as a field of this type takes it: its text for a decimal or
 * bigint, or else the nearest number.
 * @param type
 * @param text - The number as written in the query (see longNumberText).
 * @throws {Error} For a whole number past Number.MAX_SAFE_INTEGER, for any other type (see parseNumber).
 */
export const exactNumber = (type: string | undefined, text: string): string | number =>
  exactTypes.includes(type) ? text : parseNumber(text)
