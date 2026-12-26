import { ParsedQuery } from './parseQuery'
import { unmaskStrings } from './maskStrings'
import { SplitClause } from './splitClauses'
import { startsQueryMatch } from './startsQuery'

/** Reads one clause's body into the parsed query, and returns what it left of it. */
export type ClauseStep = (parsed: ParsedQuery, body: string) => string

/**
 * Each clause's own step, and what its body must start with (for the error when it doesn't). `rewrite` puts the body in
 * the form its step reads, first.
 */
export type ClauseSteps = { [keyword: string]: { step: ClauseStep, expected: string, rewrite?: (body: string) => string } }

/**
 * The error for text a step couldn't read: another query run on without a `;`, or text that doesn't belong.
 * @param rest The text left over, masked
 * @param after What was read before it, masked
 */
export const leftoverError = (rest: string, after: string): Error => {
  const shown = (text: string): string => unmaskStrings(text, '\'')
  if (startsQueryMatch.test(rest)) {
    return new Error(`Missing ; before: ${shown(rest)}`)
  }
  return new Error(`Unexpected "${shown(rest)}" after "${shown(after)}"`)
}

/**
 * Read each clause with its own step.
 * @param parsed
 * @param clauses
 * @param steps
 * @throws {Error} For a clause whose body isn't what its step expects, or has more after it.
 */
export const readClauses = (parsed: ParsedQuery, clauses: SplitClause[], steps: ClauseSteps): void => {
  for (const { keyword, body: written } of clauses) {
    const { step, expected, rewrite } = steps[keyword]
    const body = rewrite ? rewrite(written) : written
    const rest = step(parsed, body)
    if (rest === body) {
      throw new Error(`Missing ${expected} after ${keyword}${body ? `: ${unmaskStrings(body, '\'')}` : ''}`)
    }
    if (rest) {
      throw leftoverError(rest, `${keyword} ${body.slice(0, body.length - rest.length).trim()}`)
    }
  }
}
