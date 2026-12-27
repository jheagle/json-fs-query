import { inferFields } from './inferFields'
import { typeCheck } from './policies/typeCheck'

const typeOf = (...values) => {
  const { definition: [found], unclear } = inferFields(values.map(value => ({ a: value })))
  return found ? [found.type, ...(found.values ? [found.values] : []), ...(found.nullable ? ['null'] : [])] : unclear[0].reason
}

describe('inferFields (JFQ-17)', () => {
  test.each([
    ['whole numbers', [1, 2], ['int']],
    ['fractions', [1, 2.5], ['number']],
    ['a whole number too large for an int', [1, 2 ** 60], ['number']],
    ['booleans', [true, false], ['boolean']],
    ['dates', ['2024-01-02', '2024-02-29'], ['date']],
    ['timestamps', ['2024-01-02T10:00:00Z', '2024-01-02T10:00:00.000-04:00'], ['timestamp']],
    ['dates and other text', ['2024-01-02', 'soon'], ['string']],
    ['a day that does not exist', ['2024-02-30', '2024-01-01'], ['string']],
    ['text', ['a', 'b'], ['string']],
    ['repeated text', ['new', 'paid', 'new', 'paid'], ['enum', ['new', 'paid']]],
    ['the same text everywhere', ['lbs', 'lbs', 'lbs'], ['string']],
    ['numbers as text', ['1', '2.50'], ['string']],
    ['text and numbers', ['a', 1], ['string']],
    ['lists', [[], [1]], ['array']],
    ['only empty lists', [[]], ['array']],
    ['objects of any shape', [{ a: 1 }, { b: 2 }, {}], ['object']],
    ['a null among them', [1, null], ['int', 'null']]
  ])('%s', (_, values, expected) => {
    expect(typeOf(...values)).toEqual(expected)
  })

  test.each([[[[1], { a: 1 }]], [[{ a: 1 }, 'x']], [[[], 1]]])('no type fits %j', values => {
    expect(typeOf(...values)).toContain('no one type fits')
  })

  test('null in every row, and a name a query cannot use, are unclear', () => {
    expect(inferFields([{ a: null, 'my.field': 1, b: 1 }])).toEqual({
      definition: [{ name: 'b', type: 'int', optional: false, autoGenerate: false }],
      unclear: [{ name: 'a', reason: 'it is null in every row that has it' }, { name: 'my.field', reason: 'its name can\'t be used in a query: a point separates a record from its field' }]
    })
  })

  test('a field some rows do not have is optional, whichever row comes first', () => {
    const optional = inferFields([{ a: 1 }, { b: 1, a: 1 }, { a: 1, b: null }]).definition
    expect(optional.map(({ name, optional, nullable }) => [name, optional, nullable])).toEqual([['a', false, undefined], ['b', true, true]])
  })

  test('columns with the same type keep their own values', () => {
    const { definition } = inferFields([{ a: 'x', b: 'y' }, { a: 'x', b: 'z' }, { a: 'w', b: 'y' }, { a: 'w', b: 'z' }])
    expect(definition.map(({ values }) => values)).toEqual([['x', 'w'], ['y', 'z']])
  })

  test('no rows give no fields', () => {
    expect(inferFields([])).toEqual({ definition: [], unclear: [] })
  })

  test('every value fits the type suggested for it', () => {
    let seed = 20261222
    const random = () => {
      seed = seed + 0x6D2B79F5 | 0
      let mixed = Math.imul(seed ^ seed >>> 15, 1 | seed)
      mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed
      return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296
    }
    const pick = list => list[Math.floor(random() * list.length)]
    const pools = [[1, 2, -3], [1.5, 2, 1e300], ['a', 'b'], ['2024-01-02', '2024-02-30'], ['2024-01-02', '2024-03-04'],
      ['2024-01-02T10:00Z', '2024-01-02T25:00:00Z', '2024-01-02T10:00:00+0530'], [true, false], [[1], []], [{}, { a: [1] }], ['', ' ', '1'], [1, 'a', true], [2 ** 53, 1]]
    for (let round = 0; round < 1000; round++) {
      const [first, second] = [pick(pools), pick(pools)]
      const rows = Array.from({ length: 1 + Math.floor(random() * 8) }, () => ({ a: pick(first), ...(random() < 0.8 ? { b: pick([null, ...first, ...second]) } : {}) }))
      const { definition, unclear } = inferFields(rows)
      expect(definition.length + unclear.length).toBe(new Set(rows.flatMap(Object.keys)).size)
      for (const { name, type, optional, nullable, values } of definition) {
        for (const row of rows) {
          expect(name in row || optional).toBe(true)
          expect(() => typeCheck(type, row[name], nullable, values)).not.toThrow()
        }
      }
    }
  })
})
