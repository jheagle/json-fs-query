import { isEqual } from 'si-funciona'

/** Ordering only holds within one type, so 5 is neither above nor below '3'. */
const ordered = (element: any, value: any): boolean =>
  typeof element === typeof value && ['string', 'number', 'boolean'].includes(typeof element)

/**
 * Whether an array field matches a condition, by MongoDB's rules (Query an Array): when any element does. Elements
 * compare by value and type, so 5 isn't '5'.
 * - `=` a list: the whole array is that list, in that order (or an element is)
 * - `!=`: the opposite of `=`, so no element matches
 * - `in`: any element is in the list
 * - `between`: one element is inside both ends, as with $elemMatch
 *
 * A stored value that isn't an array counts as its only element. Null elements match nothing.
 * @param stored - The field's value; not null.
 * @param comparator
 * @param value - The value in the condition; not null.
 * @returns Undefined for a comparator with no rule for arrays.
 */
export const arrayMatches = (stored: any, comparator: string, value: any): boolean | undefined => {
  const elements: any[] = Array.isArray(stored) ? stored : [stored]
  const equals = (wanted: any): boolean => wanted !== null && (isEqual(stored, wanted) || elements.some(element => isEqual(element, wanted)))
  const any = (matches: (element: any) => boolean): boolean => elements.some(matches)
  switch (comparator) {
    case '=':
      return equals(value)
    case '!=':
    case '<>':
      return !equals(value)
    case 'in':
      return Array.isArray(value) && value.some(equals)
    case '>':
      return any(element => ordered(element, value) && element > value)
    case '>=':
      return any(element => ordered(element, value) && element >= value)
    case '<':
      return any(element => ordered(element, value) && element < value)
    case '<=':
      return any(element => ordered(element, value) && element <= value)
    case 'between':
      return any(element => ordered(element, value[0]) && ordered(element, value[1]) && element >= value[0] && element <= value[1])
  }
  return undefined
}
