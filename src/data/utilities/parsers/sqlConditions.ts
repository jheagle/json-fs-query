import { arraySource, maskArrays, placeholderSource } from './maskStrings'
import { numberSource } from './parseLiteralValue'

const word = '[a-z0-9_.-]'
const literalMatch: RegExp = new RegExp(`^(?:${placeholderSource}|${numberSource}|null|true|false)$`, 'i')
const arrayMatch: RegExp = new RegExp(`^${arraySource}$`)
// A number first (`1e+5` is one token), unless it starts a word; then as splitClauses
const tokenMatch: RegExp = new RegExp(`${placeholderSource}|${arraySource}|${numberSource}(?!${word})|${word}+|<>|!=|>=|<=|\\S`, 'gi')

const joiners: string[] = ['and', 'or', 'not', '(']

/** A list of literals as the array placeholder `in` and `between` take (see maskArrays). */
const asArray = (values: string[]): string =>
  maskArrays(`[${values.map(value => /^(?:null|true|false)$/i.test(value) ? value.toLowerCase() : value).join(', ')}]`)

/**
 * Write SQL's conditions the way findConditions reads them: `in (1, 2)` and `between 1 and 5` with an array,
 * `x not in (...)` (or `like`, `between`) with `not` in front, and spaces around every comparator (`a=1`).
 * @param body - A where clause body, masked (see maskStrings).
 * @throws {Error} For a list or a range with something else than values in it, a subquery among them.
 */
export const sqlConditions = (body: string): string => {
  const tokens = [...body.matchAll(tokenMatch)].map(([text]) => text)
  const lower = (index: number): string | undefined => tokens[index]?.toLowerCase()
  const isValue = (index: number): boolean => literalMatch.test(tokens[index] ?? '')
  const written: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    // Not after `and`: in `a = 1 and not like = 2`, like is a field
    if (!joiners.includes(lower(index)) && lower(index + 1) === 'not' && ['in', 'like', 'between'].includes(lower(index + 2))) {
      written.push('not', tokens[index])
      index++
      continue
    }
    written.push(tokens[index])
    if (lower(index) === 'in' && tokens[index + 1] === '(') {
      const end = tokens.indexOf(')', index)
      if (lower(index + 2) === 'select') {
        throw new Error("A select inside another one isn't supported: run it first, and put its values in the list")
      }
      const list = tokens.slice(index + 2, end)
      // Values with a comma between each two
      if (list.length % 2 === 0 || !list.every((token, position) => position % 2 ? token === ',' : literalMatch.test(token))) {
        throw new Error('"in" needs a list of values: in (1, 2)')
      }
      written.push(asArray(list.filter((token, position) => position % 2 === 0)))
      index = end
    } else if (lower(index) === 'between' && !arrayMatch.test(tokens[index + 1] ?? '') && lower(index + 1) !== '=') {
      if (!isValue(index + 1) || lower(index + 2) !== 'and' || !isValue(index + 3)) {
        throw new Error('"between" needs two values: between 1 and 5')
      }
      written.push(asArray([tokens[index + 1], tokens[index + 3]]))
      index += 3
    }
  }
  return written.join(' ')
}
