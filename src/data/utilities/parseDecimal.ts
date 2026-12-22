/** A decimal's digits on each side of the point, with no zeros in front of the whole part or after the fraction. */
export type decimalParts = { negative: boolean, whole: string, fraction: string }

/** MySQL's limits for decimal(precision, scale), and its default. */
export const maxPrecision = 65
export const maxScale = 30
export const defaultSize = { precision: 10, scale: 0 }

const decimalMatch: RegExp = /^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i
// More than any double needs (1.8e308, 5e-324); without a limit, '1e999999999' would fill the memory with zeros
const maxExponent = 400

/**
 * Read a number, or text that is one (`12.5`, `-3`, `2.5e-4`), digit by digit, so nothing is rounded.
 * @param value
 * @returns Undefined when it isn't a number.
 */
export const readDecimal = (value: any): decimalParts | undefined => {
  const found = ['number', 'bigint', 'string'].includes(typeof value) ? String(value).trim().match(decimalMatch) : null
  const exponent = Number(found?.[3] ?? 0)
  if (!found || Math.abs(exponent) > maxExponent) {
    return undefined
  }
  const [before, after = ''] = found[2].split('.')
  const digits = '0'.repeat(Math.max(0, -exponent)) + before + after + '0'.repeat(Math.max(0, exponent))
  const point = Math.max(0, -exponent) + before.length + exponent
  const whole = digits.slice(0, point).replace(/^0+/, '')
  const fraction = digits.slice(point).replace(/0+$/, '')
  return { negative: found[1] === '-' && Boolean(whole || fraction), whole, fraction }
}

/**
 * A decimal as decimal(precision, scale) stores it: rounded to the scale, half away from zero, and padded to it
 * (`12.5` is `12.50` at scale 2), as MySQL does.
 * @param parts
 * @param precision - The most digits in all.
 * @param scale - How many of them are after the point.
 * @returns Undefined when the whole part has more digits than there is room for.
 */
export const fitDecimal = ({ negative, whole, fraction }: decimalParts, precision: number, scale: number): string | undefined => {
  const kept = BigInt(whole + fraction.slice(0, scale).padEnd(scale, '0') || '0')
  const rounded = String(fraction.charAt(scale) >= '5' ? kept + BigInt(1) : kept)
  if (rounded.length > precision && rounded !== '0') {
    return undefined
  }
  const digits = rounded.padStart(scale + 1, '0')
  const point = digits.length - scale
  const sign = negative && rounded !== '0' ? '-' : ''
  return `${sign}${digits.slice(0, point)}${scale ? `.${digits.slice(point)}` : ''}`
}

/**
 * What a decimal compares by: a whole number that is the same for `12.5` and `12.50`, and in the same order as the
 * decimals. A value with more than the 30 decimals a field can have falls between the two nearest, so it equals neither.
 * @param value
 * @returns Undefined when it isn't a number.
 */
export const decimalKey = (value: any): bigint | undefined => {
  const parts = readDecimal(value)
  if (!parts) {
    return undefined
  }
  const { negative, whole, fraction } = parts
  const size = BigInt(whole + fraction.slice(0, maxScale).padEnd(maxScale, '0') + (fraction.length > maxScale ? '1' : '0'))
  return negative ? -size : size
}

/**
 * Whether a number's text has more digits than the number it reads as keeps (`0.12345678901234567891`).
 * @param text
 * @param value
 */
export const losesDigits = (text: string, value: number): boolean => {
  const [written, kept] = [readDecimal(text), readDecimal(value)]
  return written?.whole !== kept?.whole || written?.fraction !== kept?.fraction
}
