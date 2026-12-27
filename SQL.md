# The native forms and SQL

json-fs-query reads two styles of query: its own (`read`, `insert ... values a = 1`) and SQL's (`SELECT`, `INSERT INTO`).
The README says how to use each. This file records where they differ, why, and what it costs to keep both, so a change to
one is made knowing about the other.

**Where it stands (2026-12-27):** both stay, and neither is deprecated. `src/data/queries/sqlDifferences.test.js` runs the
differences below, so a change to one of them fails a test until this file is updated too.

## Same meaning, two spellings

These become the same parsed query, so they run the same code at the same speed. The README has the full tables.

| Native | SQL |
|---|---|
| `read t select a, b as c` | `SELECT a, b AS c FROM t` |
| `sort a desc` | `ORDER BY a DESC` |
| `insert t values a = 1` | `INSERT INTO t (a) VALUES (1)` |
| `delete t where a = 1` | `DELETE FROM t WHERE a = 1` |
| `drop t`, `describe t`, `show records` | `DROP TABLE t`, `DESCRIBE t`, `SHOW TABLES` |

Conditions are shared: `in [1, 2]` and `IN (1, 2)` both work in every `where`. Clause words aren't: `sort` is only for
`read`, and `ORDER BY` only for `SELECT`.

**Cost:** only parsing. A fix to filtering, sorting or writing reaches both.

## Same words, different result

| | Native | SQL | Prefer native when | Prefer SQL when |
|---|---|---|---|---|
| **Joins** | `read a.b on ...`: each row of `a` once, with its matches in a list, also when there are none | `JOIN`: one flat row for each match; `LEFT JOIN` keeps the rows without one | a page shows each thing with its list | you want a table, a count over the join, or a linking record's own fields |
| **One match** | `merge`: the row with one match's fields added. Without a match they're left out, and with several only one is used | `LEFT JOIN`: `null` without a match, a row for each of several | every row has at most one match | there can be several, or you need the `null` |
| **Groups** | `group by`: each group with its rows | `GROUP BY`: one row for each group | you show the rows under a heading | you count, add up or list the different values |
| **New fields** | `create`: a field is required unless it says otherwise | `CREATE TABLE`: a field may be `null` unless it's `NOT NULL` | a forgotten value should be an error | you paste a table from another database |

**Why they aren't one:** SQL's result is always flat rows. The native forms give nested ones, which is what a page usually
needs and what SQL has no plain way to write. Changing either to match the other would break its users.

**Cost:** two of each to maintain. A fix to one doesn't reach the other. Joins and groups are about 420 lines native
(`joinEntity`, `mergeJoins`, `reconcileJoins`, `joinBases`, `semiJoin` and their parsers) and 520 for SQL (`selectJoin`,
`aggregate` and their parsers).

## Only in one

- **Only native:** `infer schema`, `optional` and `auto` fields (`CREATE TABLE` accepts both words, which aren't SQL's), and
  `exists` / `does not exist` (`SELECT` accepts them too).
- **Only SQL:** `COUNT`, `SUM`, `AVG`, `MIN`, `MAX`, `HAVING`, `DISTINCT`, aliases for records, and joining a record to
  itself.
- **Neither yet:** `RIGHT` and `FULL JOIN`, `t.*`, a `SELECT` inside another, calculations (`a + 1`), upserts, other functions.

## Where our SQL isn't quite SQL

| Here | In MySQL | Why |
|---|---|---|
| A row can lack a field. `IS NULL` doesn't match that: use `does not exist` | Every row has every column | Rows are JSON files, and leaving a field out keeps them small |
| `=` cares about case, `LIKE` doesn't | Neither does, by default | `=` on text is exact, so it can use an index |
| `UPDATE` and `DELETE` return the rows they changed | They return a count | The caller often needs them, and they're already read |
| `INSERT INTO t VALUES (...)` without field names is an error | Goes by column order | A row's fields have no fixed order to rely on |
| `SELECT *` with a join names the joined fields `t.title` | Two columns with the same name | A JavaScript object can't hold the same key twice, and nearly every record has an `_id` |
| Selecting two fields with the same name is an error | Both are returned | The same: one would hide the other |
| A grouped `SELECT` can only show grouped fields and functions | The same (`ONLY_FULL_GROUP_BY`), but it can be turned off | The value shown would be an arbitrary one |
| Record names are letters, digits, `_` and `-`, in backticks too | Nearly anything | They are file names |

`SELECT` was compared with SQLite when it was built: thousands of random queries, joins and groups gave the same results.

## Adding or changing something

1. **SQL has it:** use SQL's words and SQL's result. New users and assistants write it that way without reading the README.
2. **Both forms can say it:** do it in the shared part (`where`, `sortBy`, `limitOffset`), so both get it.
3. **It gives nested rows:** it belongs in the native form.
4. **Not supported:** say so in the error, with what to write instead. Never a result that differs from SQL's without a word.
5. Update this file, and its test.

## When to look at this again

- **A bug has to be fixed twice.** That is the cost of keeping both, showing up. Note it here.
- **Nobody uses a form any more.** `merge` is the likeliest: `LEFT JOIN` does nearly all of it. Removing a form needs a
  notice in a minor release first, then a major.
- **SQL gets a way to give nested rows** (such as `JSON_ARRAYAGG`). Then the native joins would be a choice of style.

## An idea for later: our own terms in SQL

Instead of two whole styles, SQL could be the base, with a few terms of our own for what it has no way to say. Not planned,
and not needed now. A sketch (none of this works yet):

| Native today | SQL with our own term |
|---|---|
| `read people.tasks on people._id = tasks.owner` | `SELECT * FROM people NEST JOIN tasks ON people._id = tasks.owner` |
| `read tasks group by owner` | `SELECT * FROM tasks GROUP BY owner WITH ROWS` |

- **For it:** one style to learn, and the nested results would work with aliases and everything else `SELECT` has. The native
  forms would then be only another spelling, so whether to keep them would be a free choice.
- **Against it:** the queries look like SQL but fail in any other database, so each term has to be clearly ours. The code
  that makes nested rows stays, so it saves parsing and little else.
- **To watch for:** a new word before `JOIN` reads as an alias today (`FROM people nest JOIN tasks`), so adding one could
  change a query that works. MySQL's `WITH ROLLUP` is the pattern for `WITH ROWS`.
