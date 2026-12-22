import { readDecimal } from './parseDecimal'

// MySQL's signed BIGINT, 64 bits
export const minBigint = BigInt('-9223372036854775808')
export const maxBigint = BigInt('9223372036854775807')

/**
 * A whole number as a bigint field stores it, as text with no zeros in front (`9007199254740993`), so that every digit
 * stays. Reads numbers, BigInts and text.
 * @param value
 * @returns Undefined when it isn't a whole number.
 */
export const parseBigint = (value: any): string | undefined => {
  const parts = readDecimal(value)
  return !parts || parts.fraction ? undefined : `${parts.negative ? '-' : ''}${parts.whole || '0'}`
}
