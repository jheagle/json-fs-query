import { fieldNameProblem } from './fieldNames'
import { nameMatch } from './parsers/nameMatch'

/** An index file name: a name plus `.json`, as keyLookup makes them (e.g. `pk__id.json`). */
const lookupMatch: RegExp = /^[a-z0-9_~-]+\.json$/i

/**
 * Throw unless this is a name a record can have (letters, digits, `_` and `-`). It ends up in file paths, so a name like `../x` from a direct JS call must be refused before it reaches storage.
 * @param name
 * @param where What is being named, for the error (e.g. `create()`).
 */
export const assertValidName = (name: unknown, where: string): void => {
  if (typeof name !== 'string' || !nameMatch.test(name)) {
    throw new Error(`Invalid name ${JSON.stringify(name) ?? 'undefined'} in ${where}: names use letters, digits, _ and - only`)
  }
}

/**
 * Throw unless this is a name a field can have: a plain one, or one that queries write in backticks.
 * @param name
 * @param where What is being named, for the error.
 */
export const assertValidFieldName = (name: unknown, where: string): void => {
  const problem = typeof name === 'string' ? fieldNameProblem(name) : 'it isn\'t text'
  if (problem) {
    throw new Error(`Invalid name ${JSON.stringify(name) ?? 'undefined'} in ${where}: ${problem}`)
  }
}

/**
 * Throw unless this is a valid index file name (`<name>.json`); an empty lookup (no index file) is allowed.
 * @param lookup
 * @param where
 */
export const assertValidLookup = (lookup: unknown, where: string): void => {
  if (lookup === '' || typeof lookup === 'undefined') return
  if (typeof lookup !== 'string' || !lookupMatch.test(lookup)) {
    throw new Error(`Invalid index file ${JSON.stringify(lookup) ?? 'undefined'} in ${where}: use a name plus .json`)
  }
}

/**
 * A name starting with two underscores is for json-fs-query's own files and folders (`__indexes`, `__lock`), which a new
 * record or database of that name would get mixed up with.
 * @param name
 * @throws {Error}
 */
export const assertNotReserved = (name: string): void => {
  if (name.startsWith('__')) {
    throw new Error(`Can't create "${name}": names starting with __ are reserved for json-fs-query's own files`)
  }
}
