import { nameMatch } from './parsers/nameMatch'

// Words the query language reads as its own somewhere: a field with one of these names is safe only in backticks
const queryWords: Set<string> = new Set(('add after all alter and as asc auto avg begin between by change char column commit constraint count create cross ' +
  'database databases default delete desc describe distinct does drop enum exists false first foreign from full group having if ' +
  'in index infer inner insert into is join key left like limit max merge min modify natural not null offset on optional or order ' +
  'outer primary read records references rename right rollback schema select set show sort start sum table tables to transaction ' +
  'true union unique update use values where with').split(' '))

/** Longest field name in backticks (as in MySQL). Every name is part of a row's JSON, and some of an index file's name. */
const longestName = 64

/**
 * Whether a name reads as a name wherever a query can have one, so it needs no backticks.
 * @param name
 */
export const isPlainName = (name: string): boolean => /^[a-z_][a-z0-9_-]*$/i.test(name) && !queryWords.has(name.toLowerCase())

/**
 * Why a field can't have this name, or undefined when it can. In backticks nearly anything goes; a point would read as
 * `<record>.<field>`.
 * @param name
 */
export const fieldNameProblem = (name: string): string | undefined => {
  if (nameMatch.test(name)) return undefined
  if (!name.trim()) return 'it\'s empty'
  if (name !== name.trim()) return 'it starts or ends with a space'
  if (name.includes('.')) return 'a point separates a record from its field'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'it has a line break or another control character'
  if (name.length > longestName) return `it's longer than ${longestName} characters`
  return undefined
}

/**
 * Write a field's name for a query, in backticks, so any name can be used in one (spaces, emojis, a word like `order`).
 * For text values use quote().
 * @example
 * query(`read exercises select ${quoteName('first name')}`)
 * // read exercises select `first name`
 * @param name
 * @throws {Error} For a name no field can have.
 */
export const quoteName = (name: string): string => {
  const problem = fieldNameProblem(String(name))
  if (problem) {
    throw new Error(`Can't use ${JSON.stringify(name) ?? 'undefined'} as a name: ${problem}`)
  }
  return `\`${String(name).replace(/`/g, '``')}\``
}

/**
 * A field as a query would have it, for a message or a statement made for someone: in backticks only when it needs them.
 * @param property - `<field>` or `<record>.<field>`.
 */
export const writtenName = (property: string): string =>
  property.split('.').map(name => isPlainName(name) || fieldNameProblem(name) ? name : quoteName(name)).join('.')

/**
 * A field's name as part of a file name: each character a query needs backticks for becomes `~<its code in hex>~`, so no
 * name can reach outside its folder or hold a character some system refuses. Plain names stay as they are, and one that
 * gets too long for a file name is cut, with a number made from the whole name at its end.
 * @param name
 */
export const fileNamePart = (name: string): string => {
  const part = [...name].map(char => /[a-z0-9_-]/i.test(char) ? char : `~${char.codePointAt(0).toString(16)}~`).join('')
  if (!part.includes('~') || part.length <= 100) {
    return part
  }
  const sum = [...part].reduce((total, char) => (total * 31 + char.charCodeAt(0)) % 4294967291, 7)
  return `${part.slice(0, 90)}~~${sum.toString(16)}`
}
