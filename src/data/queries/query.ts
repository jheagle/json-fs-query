import { parser } from './parser'
import { transactionSteps } from './transactions'
import { runQuery } from '../utilities/runQuery'
import { withDatabaseLock } from '../utilities/databaseLock'
import { withWriteSet } from '../storage'

// The commands that only read, or that take the lock across programs themselves (databases, see databaseStatements)
const withoutLock: string[] = ['read', 'describe', 'show', 'infer schema', 'use', 'show databases', 'create database', 'drop database']

const writes = ({ command }: { command: string }): boolean => !withoutLock.includes(command)

/** Thrown inside a transaction's write set to drop its changes, and caught just outside it. */
class Rollback extends Error {}

/**
 * Parse a query string (one query, or several separated by `;`) and run each query in turn, resolving to one result
 * per query. The queries of one call run together, under the database lock: no other call's queries run between
 * them (see withDatabaseLock). Each query is all or nothing: one that fails changes nothing, and the queries before it
 * keep their changes (see withWriteSet). Between `begin` and `commit` the same holds for the queries together: if one
 * fails, or the transaction ends with `rollback`, none of them changes anything.
 * @param queryString
 */
export const query = async (queryString = '') => {
  const steps = transactionSteps(parser(queryString))
  return withDatabaseLock(async () => {
    const queryResults = []
    const run = async (parsed) => {
      // Each query's changes reach storage together, or not at all if it fails. Inside a transaction they join its
      // write set instead (see withWriteSet)
      const dataSet = await withWriteSet(() => runQuery(parsed), writes(parsed))
      queryResults.push(dataSet[parsed.entity])
    }
    for (const { ending, queries } of steps) {
      if (!ending) {
        await run(queries[0])
        continue
      }
      queryResults.push(null)
      try {
        await withWriteSet(async () => {
          for (const parsed of queries) {
            await run(parsed)
          }
          if (ending === 'rollback') {
            throw new Rollback()
          }
        }, queries.some(writes))
      } catch (error) {
        if (!(error instanceof Rollback)) {
          throw error
        }
      }
      queryResults.push(null)
    }
    return queryResults
  })
}
