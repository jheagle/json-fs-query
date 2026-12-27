import { fieldProperties } from '../../introspect/definitions/field'
import { keyProperties } from '../../introspect/definitions/key'
import { unmaskStrings } from './maskStrings'
import { MaskedNames } from './maskNames'
import { nameSource } from './nameMatch'
import { CreateForm, CreateItems, parseCreate, ParsedCreateQuery, parseFieldItem, parseKey } from './parseCreate'

/** SQL's form of create: `create table <name>`. Not the native create of a record named table (`create table (...)`). */
export const createTableMatch: RegExp = /^\s*create\s+table\s+[a-z0-9_-]/i

/** SQL's type names, and the type each one is here. The types that are already the same aren't listed. */
const sqlTypes: Record<string, string> = {
  varchar: 'string',
  char: 'string',
  text: 'string',
  tinytext: 'string',
  mediumtext: 'string',
  longtext: 'string',
  integer: 'int',
  tinyint: 'int',
  smallint: 'int',
  mediumint: 'int',
  float: 'number',
  double: 'number',
  real: 'number',
  numeric: 'decimal',
  dec: 'decimal',
  bool: 'boolean',
  datetime: 'timestamp'
}
// The types whose brackets mean something here. Elsewhere they are a length or a display width (varchar(50), int(11))
const sizedTypes: string[] = ['decimal', 'enum']

const actionSource = '((?:\\s+on\\s+(?:delete|update)\\s+(?:restrict|no\\s+action|cascade|set\\s+null|set\\s+default))*)'
const typeMatch: RegExp = new RegExp(`^(${nameSource})\\s+(${nameSource})\\s*(?:\\(([^()]*)\\))?((?:\\s*[\\s\\S]*)?)$`, 'i')

// What can follow a field's type. Each is tried in turn at the start of what is left
const modifiers: Array<[string, RegExp]> = [
  ['primary', /^primary\s+key(?![a-z0-9_-])/i],
  ['unique', /^unique(?:\s+key)?(?![a-z0-9_-])/i],
  ['references', new RegExp(`^(references\\s+${nameSource}\\s*\\([^()]*\\))${actionSource}`, 'i')],
  ['not null', /^not\s+null(?![a-z0-9_-])/i],
  ['null', /^null(?![a-z0-9_-])/i],
  ['optional', /^optional(?![a-z0-9_-])/i],
  ['auto', /^auto(?![a-z0-9_-])/i],
  ['now', /^default\s+(?:current_timestamp|now(?=\s*\())(?:\s*\(\s*\d*\s*\))?(?![a-z0-9_-])/i],
  ['today', /^default\s+(?:\(\s*(?:current_date(?:\s*\(\s*\))?|curdate\s*\(\s*\))\s*\)|current_date(?:\s*\(\s*\))?|curdate\s*\(\s*\))(?![a-z0-9_-])/i],
  ['uuid', /^default\s+(?:\(\s*uuid\s*\(\s*\)\s*\)|uuid\s*\(\s*\))/i],
  ['default', /^default\s+[^\s()]+/i]
]

// What SQL has and this doesn't, with what to do instead
const unsupported: Array<[RegExp, string]> = [
  [/^auto_increment/i, 'AUTO_INCREMENT isn\'t supported: ids are generated as UUIDs, so write "string auto" for the field'],
  [/^unsigned|^zerofill/i, 'UNSIGNED and ZEROFILL aren\'t supported: leave them out'],
  [/^comment/i, 'COMMENT isn\'t supported: leave it out, or write it as -- a comment'],
  [/^check/i, 'CHECK isn\'t supported: leave it out (an enum can limit a field to a list of values)'],
  [/^collate|^character\s+set|^charset/i, 'COLLATE and CHARACTER SET aren\'t supported: leave them out (text is always UTF-8)'],
  [/^on\s+update/i, 'ON UPDATE CURRENT_TIMESTAMP isn\'t supported: set the field in each update'],
  [/^generated|^as\s*\(/i, 'Generated columns aren\'t supported']
]

const lengthMatch: RegExp = /^\s*\d+\s*(?:,\s*\d+\s*)?$/

const shown = (text: string): string => unmaskStrings(text.trim(), '\'')

/**
 * Refuse what a foreign key can't do here. A referenced row can't be deleted or changed, which is what `restrict` and
 * `no action` ask for.
 */
const assertActions = (actions: string = ''): void => {
  const [found] = actions.match(/cascade|set\s+null|set\s+default/i) ?? []
  if (found) {
    throw new Error(`${found.toUpperCase()} isn't supported: a row that others reference can't be deleted, so leave it out or write RESTRICT`)
  }
}

/** One of SQL's fields: the field, the keys written on it, and whether it follows SQL's rule for null (withSqlNull). */
export type SqlField = {
  field: fieldProperties
  keys: keyProperties[]
  plain: boolean
}

/**
 * Read one of SQL's fields: `<name> <type> [not null | null] [default <value>] [primary key] [unique]
 * [references <record> (<field>)]`, in any order. The native modifiers `optional` and `auto` work too.
 * @param item
 */
export const parseSqlField = (item: string): SqlField => {
  const found = item.match(typeMatch)
  if (!found) {
    throw new Error(`Expected a field (<name> <type> ...) or a key in: ${shown(item)}`)
  }
  const [, name, typeName, size, following] = found
  const written = typeName.toLowerCase()
  if (written === 'serial') {
    throw new Error(`SERIAL isn't supported: ids are generated as UUIDs, so write "${name} string auto"`)
  }
  if (written === 'json') {
    throw new Error(`Field "${name}" is JSON: say which it holds, object or array`)
  }
  // tinyint(1) is how MySQL stores (and shows) a boolean
  const isBoolean = written === 'tinyint' && size?.trim() === '1'
  const type = isBoolean ? 'boolean' : Object.prototype.hasOwnProperty.call(sqlTypes, written) ? sqlTypes[written] : written
  if (typeof size !== 'undefined' && !sizedTypes.includes(type) && !lengthMatch.test(size)) {
    throw new Error(`Expected a length in the brackets after the type of field "${name}", such as varchar(50), not (${shown(size)})`)
  }
  let rest = following.trim()
  if (written === 'double') {
    rest = rest.replace(/^precision(?![a-z0-9_-])\s*/i, '')
  }
  const native: string[] = [name, typeof size !== 'undefined' && sizedTypes.includes(type) ? `${type}(${size})` : type === written ? typeName : type]
  const keys: keyProperties[] = []
  const seen = new Set<string>()
  while (rest) {
    const [modifier, match] = modifiers.find(([, expression]) => expression.test(rest)) ?? []
    if (!match) {
      const [, reason] = unsupported.find(([expression]) => expression.test(rest)) ?? []
      throw new Error(reason ? `${reason} (field "${name}")` : `Unrecognized "${shown(rest.split(/\s/)[0])}" for field "${name}" in: ${shown(item)}`)
    }
    const [text, reference, actions] = rest.match(match)
    seen.add(modifier)
    switch (modifier) {
      case 'primary':
      case 'unique':
        keys.push({ type: modifier, fields: [name] })
        break
      case 'references':
        assertActions(actions)
        keys.push(parseKey(`foreign key (${name}) ${reference}`))
        break
      case 'now':
      case 'today':
        native.push(`default ${modifier}`)
        break
      case 'uuid':
        native.push('auto')
        break
      default:
        // MySQL writes a boolean's default as 0 or 1
        native.push(type === 'boolean' ? text.replace(/\s[01]$/, digit => digit.trim() === '1' ? ' true' : ' false') : text)
    }
    rest = rest.slice(text.length).trim()
  }
  const field = parseFieldItem(native.join(' '))
  return { field, keys, plain: !['not null', 'primary', 'optional', 'auto', 'uuid'].some(word => seen.has(word)) }
}

/**
 * Give a field SQL's own rule for null: unless it is `not null` (or in the primary key), it may hold null, and it is null
 * when it's left out and has no default. A native field is the other way round: required unless it says otherwise.
 * @param field
 */
export const withSqlNull = (field: fieldProperties): fieldProperties =>
  Object.assign({}, field, { nullable: true }, field.useDefault ? {} : { useDefault: true, defaultValue: null })

// Keys as SQL writes them. A key's own name isn't kept: its index file is named after its fields
const constraintMatch: RegExp = new RegExp(`^constraint\\s+(?:(?!(?:primary|unique|foreign|check)(?![a-z0-9_-]))${nameSource}\\s+)?`, 'i')
const uniqueMatch: RegExp = new RegExp(`^unique(?:\\s+(?:key|index))?(?:\\s+${nameSource})?\\s*(\\([^()]*\\))$`, 'i')
const indexMatch: RegExp = new RegExp(`^(?:key|index)(?:\\s+${nameSource})?\\s*(\\([^()]*\\))$`, 'i')
const foreignMatch: RegExp = new RegExp(`^foreign\\s+key(?:\\s+${nameSource})?\\s*(\\([^()]*\\)\\s*references\\s+${nameSource}\\s*\\([^()]*\\))${actionSource}$`, 'i')

/** One of SQL's keys, or null when the item is a field. */
const parseSqlKey = (written: string): keyProperties | null => {
  const item = written.replace(constraintMatch, '')
  const foreign = item.match(foreignMatch)
  if (foreign) {
    assertActions(foreign[2])
    return parseKey(`foreign key ${foreign[1]}`)
  }
  const key = parseKey(item.replace(uniqueMatch, 'unique $1').replace(indexMatch, 'index $1'))
  if (!key && (item !== written || /^check\s*\(/i.test(item))) {
    throw new Error(/^check/i.test(item)
      ? 'CHECK isn\'t supported: leave it out (an enum can limit a field to a list of values)'
      : `Expected primary key, unique or foreign key after constraint in: ${shown(written)}`)
  }
  return key
}

const readItems = (items: string[], restore: MaskedNames['restore']): CreateItems => {
  const fields: SqlField[] = []
  const keys: keyProperties[] = []
  for (const item of items) {
    const key = parseSqlKey(item)
    if (key) {
      keys.push(key)
    } else {
      const field = parseSqlField(item)
      fields.push(field)
      keys.push(...field.keys)
    }
  }
  const primary = keys.filter(({ type }) => type === 'primary').flatMap(key => key.fields)
  return {
    definition: fields.map(({ field, plain }) => plain && !restore(primary).includes(restore(field.name)) ? withSqlNull(field) : field),
    keys
  }
}

const sqlForm: CreateForm = {
  head: new RegExp(`^\\s*create\\s+table\\s+(if\\s+not\\s+exists\\s+)?(${nameSource})\\s*\\(`, 'i'),
  expected: 'Expected: create table [if not exists] <name> (<fields and keys>)',
  readItems,
  after: rest => {
    throw new Error(`Nothing can follow the brackets of create table (such as ENGINE or CHARSET). Leave out: ${rest}`)
  }
}

/**
 * Parse SQL's create: `create table [if not exists] <name> (<field>, ..., <key>, ...)`, strings and arrays already
 * masked. It runs as a create.
 * @param query
 * @param restore - Puts back the names in backticks (see maskNames).
 */
export const parseCreateTable = (query: string, restore?: MaskedNames['restore']): ParsedCreateQuery => parseCreate(query, restore, sqlForm)
