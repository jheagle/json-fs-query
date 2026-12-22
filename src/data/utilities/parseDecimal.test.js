import { decimalKey, fitDecimal, losesDigits, readDecimal } from './parseDecimal'

const fit = (value, precision, scale) => fitDecimal(readDecimal(value), precision, scale)

describe('fitDecimal', () => {
  test.each([
    ['12.5', 10, 2, '12.50'],
    [12.5, 10, 2, '12.50'],
    ['12.345', 10, 2, '12.35'],
    ['-12.345', 10, 2, '-12.35'],
    ['12.344999', 10, 2, '12.34'],
    ['999.994', 5, 2, '999.99'],
    ['999.995', 5, 2, undefined],
    ['1000', 5, 2, undefined],
    ['9.99', 3, 1, '10.0'],
    ['2.5', 10, 0, '3'],
    ['-0.4', 10, 0, '0'],
    ['-0', 10, 2, '0.00'],
    ['0.05', 2, 2, '0.05'],
    ['0.99', 2, 2, '0.99'],
    ['1', 2, 2, undefined],
    ['0', 1, 1, '0.0'],
    ['007.10', 3, 1, '7.1'],
    ['1.5e3', 10, 1, '1500.0'],
    ['2.5e-4', 10, 5, '0.00025'],
    [1e21, 25, 0, '1000000000000000000000'],
    ['+.5', 10, 1, '0.5'],
    ['5.', 10, 1, '5.0'],
    ['12345678901234567890123456789012345.123456789012345678901234567895', 65, 30, '12345678901234567890123456789012345.123456789012345678901234567895']
  ])('%s as decimal(%s, %s) is %s', (value, precision, scale, expected) => {
    expect(fit(value, precision, scale)).toBe(expected)
  })
})

describe('readDecimal', () => {
  test.each(['', ' ', '.', 'abc', '1.2.3', '0x10', '1e', '1e999999999', NaN, Infinity, true, null, undefined, [], [5], {}])('%p is not a decimal', value => {
    expect(readDecimal(value)).toBe(undefined)
  })
})

describe('decimalKey', () => {
  test.each([['12.5', '12.50'], [12.5, '12.50'], ['-0', 0], ['1e2', 100]])('%s and %s are the same', (a, b) => {
    expect(decimalKey(a)).toBe(decimalKey(b))
  })

  test('orders by every digit, below and above zero', () => {
    const inOrder = ['-12345678901234567890.2', '-12345678901234567890.1', '-9', '-0.1', '0', '1e-30', '9', '10', '12345678901234567890.1', '12345678901234567890.2']
    const keys = inOrder.map(decimalKey)
    keys.slice(1).forEach((key, position) => expect(key > keys[position]).toBe(true))
  })

  test('a value finer than any field equals neither neighbour', () => {
    const fine = decimalKey('0.0000000000000000000000000000015')
    expect(fine > decimalKey('1e-30')).toBe(true)
    expect(fine < decimalKey('2e-30')).toBe(true)
  })
})

test.each([['0.1', false], ['1.50', false], ['2.5e-4', false], ['0.1000000000000000055', true], ['1234567890.12345678', true]])('losesDigits(%s) is %s', (text, expected) => {
  expect(losesDigits(text, Number(text))).toBe(expected)
})
