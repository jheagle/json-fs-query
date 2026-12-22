import { arrayMatches } from './arrayMatches'

const tags = ['red', 'blank']
const sizes = [14, 21]

describe('arrayMatches', () => {
  test.each([
    ['any element equals it', tags, '=', 'red', true],
    ['no element equals it', tags, '=', 'blue', false],
    ['the exact list', tags, '=', ['red', 'blank'], true],
    ['the list in another order', tags, '=', ['blank', 'red'], false],
    ['part of the list', tags, '=', ['red'], false],
    ['an empty list for an empty array', [], '=', [], true],
    ['an empty list for a filled array', tags, '=', [], false],
    ['an element that is a list', [['a', 'b'], 'c'], '=', ['a', 'b'], true],
    ['another type', [5], '=', '5', false],
    ['not equal: an element equals it', tags, '!=', 'red', false],
    ['not equal: none does', tags, '!=', 'blue', true],
    ['not equal: an empty array', [], '<>', 'red', true],
    ['in: an element is listed', tags, 'in', ['blue', 'red'], true],
    ['in: none is', tags, 'in', ['blue'], false],
    ['in: the whole array is listed', tags, 'in', [['red', 'blank']], true],
    ['greater: any element', sizes, '>', 20, true],
    ['greater: none', sizes, '>', 21, false],
    ['at least', sizes, '>=', 21, true],
    ['less: any element', sizes, '<', 15, true],
    ['less: none', sizes, '<', 14, false],
    ['at most', sizes, '<=', 14, true],
    ['order needs the same type', ['30'], '>', 20, false],
    ['order of an empty array', [], '<', 5, false],
    ['order against a list', sizes, '>', [1], false],
    ['between: one element inside', sizes, 'between', [20, 25], true],
    ['between: different elements for each end', [10, 30], 'between', [15, 25], false],
    ['a null element equals nothing', [null], '=', 'red', false],
    ['a null element is not ordered', [null], '<', 5, false],
    ['a null in the list matches no null element', [null], 'in', [null], false],
    ['a stored value that is not an array', 'red', '=', 'red', true]
  ])('%s', (_, stored, comparator, value, expected) => {
    expect(arrayMatches(stored, comparator, value)).toBe(expected)
  })

  test('has no rule for other comparators', () => {
    expect(arrayMatches(tags, 'like', 'r%')).toBe(undefined)
  })
})
