import { typeCheck } from './typeCheck'

describe('typeCheck', () => {
  test('passes an undefined value through unchanged, for optional fields', () => {
    expect(typeCheck('string', undefined)).toBeUndefined()
  })

  test('does not constrain an unrecognized type name', () => {
    expect(typeCheck('whatever', 42)).toBe(42)
  })

  describe('string', () => {
    test('leaves an existing string alone', () => {
      expect(typeCheck('string', 'foo')).toBe('foo')
    })

    test('coerces a non-string to a string', () => {
      expect(typeCheck('string', 42)).toBe('42')
    })
  })

  describe('number', () => {
    test('leaves a number alone, fractions and negatives included', () => {
      expect(typeCheck('number', 1.5)).toBe(1.5)
      expect(typeCheck('number', -3)).toBe(-3)
      expect(typeCheck('number', 0)).toBe(0)
    })

    test('coerces numeric text, exponents included', () => {
      expect(typeCheck('number', '2.5')).toBe(2.5)
      expect(typeCheck('number', '2.5e-4')).toBe(0.00025)
    })

    test('rejects what is not a finite number', () => {
      for (const value of ['abc', '', ' ', true, false, Infinity, NaN, {}, []]) {
        expect(() => typeCheck('number', value)).toThrow('is not a valid number')
      }
    })

    test('keeps a null for a nullable field, and rejects it otherwise', () => {
      expect(typeCheck('number', null, true)).toBeNull()
      expect(() => typeCheck('number', null)).toThrow('Value "null" is not allowed')
    })
  })

  describe('int', () => {
    test('leaves an existing integer alone', () => {
      expect(typeCheck('int', 42)).toBe(42)
    })

    test('coerces a numeric string to a number', () => {
      expect(typeCheck('int', '42')).toBe(42)
    })

    test('rejects a non-integer number', () => {
      expect(() => typeCheck('int', 4.2)).toThrow('Value "4.2" is not a valid int')
    })

    test('rejects a value that cannot be coerced to a number', () => {
      expect(() => typeCheck('int', 'not a number')).toThrow('Value "not a number" is not a valid int')
    })

    test('rejects an integer too large to hold exactly, rather than storing it rounded', () => {
      expect(() => typeCheck('int', '9007199254740993')).toThrow('Value "9007199254740993" is too large for an int (the largest is 9007199254740991)')
      expect(() => typeCheck('int', -(2 ** 53))).toThrow('is too large for an int')
      expect(typeCheck('int', Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER)
      expect(typeCheck('int', Number.MIN_SAFE_INTEGER)).toBe(Number.MIN_SAFE_INTEGER)
    })
  })

  describe('boolean', () => {
    test('leaves an existing boolean alone', () => {
      expect(typeCheck('boolean', false)).toBe(false)
    })

    test('coerces the strings "true"/"false" to real booleans', () => {
      expect(typeCheck('boolean', 'true')).toBe(true)
      expect(typeCheck('boolean', 'false')).toBe(false)
    })

    test('rejects anything else', () => {
      expect(() => typeCheck('boolean', 'yes')).toThrow('Value "yes" is not a valid boolean')
    })
  })

  describe('object', () => {
    test('accepts a plain object', () => {
      const value = { a: 1 }
      expect(typeCheck('object', value)).toBe(value)
    })

    test('rejects null, as a field that is not nullable', () => {
      expect(() => typeCheck('object', null)).toThrow('Value "null" is not allowed: the field is not nullable')
    })

    test('rejects an array', () => {
      expect(() => typeCheck('object', [])).toThrow('is not a valid object')
    })

    test('rejects a primitive', () => {
      expect(() => typeCheck('object', 'foo')).toThrow('is not a valid object')
    })
  })

  describe('array', () => {
    test('accepts an array', () => {
      const value = [1, 2, 3]
      expect(typeCheck('array', value)).toBe(value)
    })

    test('rejects a non-array', () => {
      expect(() => typeCheck('array', { a: 1 })).toThrow('is not a valid array')
    })
  })
  describe('null', () => {
    test.each(['string', 'int', 'boolean', 'object', 'array', 'whatever'])('keeps a real null for a nullable %s field', type => {
      expect(typeCheck(type, null, true)).toBeNull()
    })

    test.each(['string', 'int', 'boolean', 'object', 'array', 'whatever'])('rejects null for a %s field that is not nullable', type => {
      expect(() => typeCheck(type, null)).toThrow('Value "null" is not allowed: the field is not nullable')
    })

    test('a nullable field still checks its other values', () => {
      expect(typeCheck('int', '42', true)).toBe(42)
      expect(() => typeCheck('int', 'x', true)).toThrow('Value "x" is not a valid int')
    })
  })

  describe('enum', () => {
    const values = ['new', 'paid', 'shipped']

    test('takes one of the listed values', () => {
      expect(typeCheck('enum', 'paid', false, values)).toBe('paid')
    })

    test('rejects anything else, a different case included', () => {
      expect(() => typeCheck('enum', 'lost', false, values)).toThrow('Value "lost" is not one of \'new\', \'paid\', \'shipped\'')
      expect(() => typeCheck('enum', 'PAID', false, values)).toThrow('is not one of')
      expect(() => typeCheck('enum', 1, false, values)).toThrow('is not one of')
    })

    test('keeps a null for a nullable field', () => {
      expect(typeCheck('enum', null, true, values)).toBeNull()
    })
  })
})
