import { unmaskStrings } from './maskStrings'
import { startsQueryMatch } from './startsQuery'

export type ParsedTransactionStatement = {
  command: 'begin' | 'commit' | 'rollback'
  entity: string
}

/** The statements that start and end a transaction, in the words SQL uses. */
export const transactionStatementMatch: RegExp = /^\s*(?:begin|commit|rollback|start)(?![a-z0-9_-])/i

const statementMatch: RegExp =
  /^\s*(start\s+transaction|(?:begin|commit|rollback)(?:\s+(?:transaction|work))?)(?![a-z0-9_-])/i

/**
 * Read `begin` (or `start transaction`), `commit` or `rollback`. Each takes an optional `transaction` or `work` after
 * it, as in SQL, which changes nothing.
 * @param query - The statement, with its strings and arrays masked (see maskStrings).
 */
export const parseTransactionStatement = (query: string): ParsedTransactionStatement => {
  const found = query.match(statementMatch)
  if (!found) {
    throw new Error('Expected: start transaction')
  }
  const rest = query.slice(found[0].length).trim()
  if (rest) {
    const shown = unmaskStrings(rest, '\'')
    throw new Error(startsQueryMatch.test(rest) ? `Missing ; before: ${shown}` : `Unexpected "${shown}" after "${found[1]}"`)
  }
  const [word] = found[1].toLowerCase().split(/\s+/)
  return { command: word === 'start' ? 'begin' : word as ParsedTransactionStatement['command'], entity: '' }
}
