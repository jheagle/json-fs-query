import type { ParsedQuery } from '../utilities/parsers/parseQuery'

// These change which database is in use, or the list of databases, which a transaction (one database's files) can't undo
const outsideOnly: string[] = ['use', 'create database', 'drop database']

/** A part of one call: the queries of one transaction, or one query on its own. */
export type Step = {
  // How the transaction ends; undefined for a query on its own
  ending?: 'commit' | 'rollback'
  queries: ParsedQuery[]
}

/**
 * Group a call's queries into steps: each transaction (from its `begin` to its `commit` or `rollback`, both left out),
 * and each query outside one.
 * @param queries
 * @throws {Error} For a transaction that isn't ended in the same call, a `commit` or `rollback` without a `begin`, a
 * `begin` inside a transaction, or a statement about databases inside one.
 */
export const transactionSteps = (queries: ParsedQuery[]): Step[] => {
  const steps: Step[] = []
  let open: ParsedQuery[] | undefined
  for (const parsed of queries) {
    const { command } = parsed
    if (command === 'begin') {
      if (open) {
        throw new Error('"begin" inside a transaction that is already open: "commit" or "rollback" the first one before it')
      }
      open = []
    } else if (command === 'commit' || command === 'rollback') {
      if (!open) {
        throw new Error(`"${command}" has no "begin" before it`)
      }
      steps.push({ ending: command, queries: open })
      open = undefined
    } else if (open) {
      if (outsideOnly.includes(command)) {
        throw new Error(`"${command}" can't run inside a transaction: put it before "begin" or after the end`)
      }
      open.push(parsed)
    } else {
      steps.push({ queries: [parsed] })
    }
  }
  if (open) {
    throw new Error('"begin" has no "commit" or "rollback" after it in the same call')
  }
  return steps
}
