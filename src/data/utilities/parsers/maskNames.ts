import { fieldNameProblem, isPlainName, quoteName } from '../fieldNames'
import { nameMatch } from './nameMatch'
import { scanQuery } from './scanQuery'

export type MaskedNames = {
  // The query with a plain word in place of each name in backticks
  query: string
  // Put the names back in what was read from it
  restore: <T>(parsed: T) => T
  // Put them back in a text, as they were written
  show: (text: string) => string
}

/**
 * Put a plain word in place of each name in backticks, so every parser reads it as it reads any name: spaces, emojis and
 * words like `order` can't be taken for something else. A name that is safe without its backticks only loses them.
 * @param text - One query.
 * @throws {Error} For a name no field can have.
 */
export const maskNames = (text: string): MaskedNames => {
  if (!text.includes('`')) {
    return { query: text, restore: parsed => parsed, show: shown => shown }
  }
  const { names, strings } = scanQuery(text)
  // A start that nothing in the query has, so a value can't be taken for a name
  let prefix = 'quoted'
  while ([text, ...strings.map(({ value }) => value)].some(part => part.toLowerCase().includes(prefix))) {
    prefix += '_'
  }
  const masked: string[] = []
  const parts: string[] = []
  let copied = 0
  for (const { start, end, value } of names) {
    const problem = fieldNameProblem(value)
    if (problem) {
      throw new Error(`Can't use ${text.slice(start, end)} as a name: ${problem}`)
    }
    if (!isPlainName(value) && !masked.includes(value)) {
      masked.push(value)
    }
    const name = isPlainName(value) ? value : `${prefix}${masked.indexOf(value)}x`
    // Never one word with what's next to it
    const before = /[a-z0-9_-]/i.test(text[start - 1] ?? '') ? ' ' : ''
    const after = /[a-z0-9_-]/i.test(text[end] ?? '') ? ' ' : ''
    parts.push(text.slice(copied, start), before, name, after)
    copied = end
  }
  parts.push(text.slice(copied))

  const maskedMatch = new RegExp(`${prefix}(\\d+)x`, 'g')
  // `<name>` or `<record>.<name>`, and not a longer text with a name in it
  const nameOnly = new RegExp(`^(?:[a-z0-9_-]+\\.)?${prefix}\\d+x$|^${prefix}\\d+x\\.[a-z0-9_-]+$`, 'i')
  const show = (shown: string): string => shown.replace(maskedMatch, (found, index) => quoteName(masked[index]))
  const restoreText = (found: string): string =>
    nameOnly.test(found) ? found.replace(maskedMatch, (word, index) => masked[index]) : show(found)
  const restore = (value: any): any => {
    if (typeof value === 'string') {
      return restoreText(value)
    }
    if (Array.isArray(value)) {
      return value.map(restore)
    }
    if (value === null || typeof value !== 'object') {
      return value
    }
    return Object.fromEntries(Object.entries(value).map(([key, inside]) => {
      const restored = restore(inside)
      // Records and databases are files and folders, so their names stay plain
      // (a foreign key's lookup is the other record's file)
      const name = ['entity', 'joinEntity', 'lookup'].includes(key) && restored !== inside ? String(restored).replace(/\.json$/, '') : 'plain'
      if (!nameMatch.test(name)) {
        throw new Error(`Can't use ${show(inside as string).replace(/\.json$/, '')} as the name of a record or database, which is also a file's: use letters, digits, _ and - only`)
      }
      return [restoreText(key), restored]
    }))
  }
  return { query: parts.join(''), restore, show }
}
