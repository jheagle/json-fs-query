import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'
import { query } from './query'
import { parser } from './parser'

const databasePath = 'sql-tables-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(setUp.beforeEach)
afterEach(setUp.afterEach)

const run = async text => (await query(text)).pop()

/** `not null` written out and left out mean the same in the native form. */
const meaning = text => JSON.parse(JSON.stringify(parser(text), (key, value) => key === 'nullable' && value === false ? undefined : value))

describe('the SQL form parses as the native one', () => {
  test.each([
    ['CREATE TABLE t (a INT NOT NULL, b VARCHAR(50) NOT NULL)', 'create t (a int, b string)'],
    ['create table if not exists t(a int not null)', 'create if not exists t (a int)'],
    ['CREATE TABLE t (a INT, b TEXT NULL)', 'create t (a int null default null, b string null default null)'],
    ["CREATE TABLE t (a INT DEFAULT -5, b CHAR(2) NOT NULL DEFAULT 'x, (y')", "create t (a int null default -5, b string default 'x, (y')"],
    ['CREATE TABLE t (a INT(11) PRIMARY KEY, b string UNIQUE)', 'create t (a int, b string null default null, primary key (a), unique (b))'],
    ['CREATE TABLE t (a INT, b INT, PRIMARY KEY (a, b))', 'create t (a int, b int, primary key (a, b))'],
    ['CREATE TABLE t (_id string auto primary key, b string optional)', 'create t (_id string auto, b string optional, primary key (_id))'],
    ['CREATE TABLE t (a CHAR(36) DEFAULT (UUID()) PRIMARY KEY)', 'create t (a string auto, primary key (a))'],
    ['CREATE TABLE t (a DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, b TIMESTAMP(3) DEFAULT NOW() NOT NULL, c DATE NOT NULL DEFAULT (CURRENT_DATE), d DATE DEFAULT CURDATE() NOT NULL)',
      'create t (a timestamp default now, b timestamp default now, c date default today, d date default today)'],
    ['CREATE TABLE t (a NUMERIC(10, 2) NOT NULL, b DOUBLE PRECISION NOT NULL, c FLOAT NOT NULL, d BIGINT(20) NOT NULL, e SMALLINT NOT NULL)', 'create t (a decimal(10, 2), b number, c number, d bigint, e int)'],
    ['CREATE TABLE t (a TINYINT(1) NOT NULL DEFAULT 1, b BOOL NOT NULL DEFAULT false, c TINYINT(4) NOT NULL DEFAULT 1)', 'create t (a boolean default true, b boolean default false, c int default 1)'],
    ["CREATE TABLE t (a ENUM('x', 'y') NOT NULL DEFAULT 'x')", "create t (a enum('x', 'y') default 'x')"],
    ['CREATE TABLE t (a INT NOT NULL REFERENCES o (b) ON DELETE RESTRICT)', 'create t (a int, foreign key (a) references o (b))'],
    ['CREATE TABLE t (a INT NOT NULL, b INT NOT NULL, c INT NOT NULL, CONSTRAINT pk PRIMARY KEY (a), CONSTRAINT UNIQUE KEY u (b), KEY k (b, c), INDEX (c), CONSTRAINT fk FOREIGN KEY (c) REFERENCES o (d) ON DELETE NO ACTION ON UPDATE RESTRICT)',
      'create t (a int, b int, c int, primary key (a), unique (b), index (b, c), index (c), foreign key (c) references o (d))'],
    ['ALTER TABLE t ADD COLUMN a VARCHAR(10) NOT NULL', 'alter t add a string'],
    ['ALTER TABLE t ADD a INT', 'alter t add a int null default null'],
    ['ALTER TABLE t ADD a DECIMAL(5, 2) NOT NULL DEFAULT 1.50', 'alter t add a decimal(5, 2) default 1.50'],
    ['ALTER TABLE t DROP COLUMN a', 'alter t drop a'],
    ['alter table t drop a', 'alter t drop a'],
    ['ALTER TABLE t RENAME COLUMN a TO b', 'alter t rename a to b'],
    ['ALTER TABLE t MODIFY COLUMN a INT NOT NULL', 'alter t modify a int'],
    ['DROP TABLE t', 'drop t'],
    ['DROP TABLE IF EXISTS t', 'drop if exists t'],
    ['DESC t', 'describe t'],
    ['describe table t', 'describe t'],
    ['SHOW TABLES', 'show records']
  ])('%s', (sql, native) => {
    expect(meaning(sql)).toEqual(meaning(native))
  })

  test('records named table, desc and tables still work in the native form', () => {
    expect(parser('create table (a int)')).toMatchObject([{ command: 'create', entity: 'table', create: { definition: [{ name: 'a', type: 'int' }] } }])
    expect(parser('create table (a int)')[0].create.definition[0].nullable).toBeUndefined()
    expect(parser('drop table')).toMatchObject([{ command: 'drop', entity: 'table' }])
    expect(parser('describe table; describe desc')).toMatchObject([{ entity: 'table' }, { entity: 'desc' }])
    expect(parser('alter table add note string')).toMatchObject([{ entity: 'table', alter: { action: 'add', field: { name: 'note', type: 'string' } } }])
    expect(parser('alter table drop rename')).toMatchObject([{ entity: 'table', alter: { action: 'drop', name: 'rename' } }])
  })
})

describe('what SQL has and this doesn\'t is an error that says what to do', () => {
  test.each([
    ['CREATE TABLE t (id INT AUTO_INCREMENT)', 'AUTO_INCREMENT isn\'t supported: ids are generated as UUIDs, so write "string auto" for the field (field "id")'],
    ['CREATE TABLE t (id SERIAL)', 'SERIAL isn\'t supported: ids are generated as UUIDs, so write "id string auto"'],
    ['CREATE TABLE t (a INT UNSIGNED NOT NULL)', 'UNSIGNED and ZEROFILL aren\'t supported: leave them out (field "a")'],
    ["CREATE TABLE t (a INT COMMENT 'x')", 'COMMENT isn\'t supported'],
    ['CREATE TABLE t (a INT CHECK (a > 1))', 'CHECK isn\'t supported'],
    ['CREATE TABLE t (a INT, CONSTRAINT c CHECK (a > 1))', 'CHECK isn\'t supported'],
    ['CREATE TABLE t (a INT, CHECK (a > 1))', 'CHECK isn\'t supported'],
    ['CREATE TABLE t (a TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)', 'ON UPDATE CURRENT_TIMESTAMP isn\'t supported'],
    ['CREATE TABLE t (a VARCHAR(5) COLLATE utf8mb4_bin)', 'COLLATE and CHARACTER SET aren\'t supported'],
    ['CREATE TABLE t (a JSON)', 'Field "a" is JSON: say which it holds, object or array'],
    ['CREATE TABLE t (a INT REFERENCES o (b) ON DELETE CASCADE)', 'CASCADE isn\'t supported: a row that others reference can\'t be deleted, so leave it out or write RESTRICT'],
    ['CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES o (b) ON UPDATE SET NULL)', 'SET NULL isn\'t supported'],
    ['CREATE TABLE t (a INT) ENGINE=InnoDB', 'Nothing can follow the brackets of create table (such as ENGINE or CHARSET). Leave out: ENGINE=InnoDB'],
    ['CREATE TABLE t (a INT) DROP TABLE t', 'Missing ; before: DROP TABLE t'],
    ['CREATE TABLE t (a BLOB)', 'Unknown type "BLOB" for field "a"'],
    ['CREATE TABLE t (a VARCHAR(max))', 'Expected a length in the brackets after the type of field "a", such as varchar(50), not (max)'],
    ['CREATE TABLE t (a INT NOPE)', 'Unrecognized "NOPE" for field "a" in: a INT NOPE'],
    ['CREATE TABLE t (a INT, a INT)', 'Field "a" is given twice'],
    ['CREATE TABLE t (a INT PRIMARY KEY, b INT PRIMARY KEY)', 'Only one primary key is allowed'],
    ['CREATE TABLE t (a INT NOT NULL NULL)', '"null" is given twice for field "a"'],
    ['CREATE TABLE t LIKE o', 'Expected: create table [if not exists] <name> (<fields and keys>)'],
    ['CREATE TABLE __RECORDS (a INT)', '__RECORDS is reserved'],
    ['ALTER TABLE t ADD a INT, ADD b INT', 'Each alter table makes one change'],
    ['ALTER TABLE t ADD INDEX (a)', 'alter table can\'t add or drop keys yet, only fields'],
    ['ALTER TABLE t DROP PRIMARY KEY', 'alter table can\'t add or drop keys yet, only fields'],
    ['ALTER TABLE t ADD a INT UNIQUE', 'alter table can\'t add or drop keys yet, only fields'],
    ['ALTER TABLE t CHANGE a b INT', 'CHANGE isn\'t supported: write alter table t rename column <field> to <name>, then modify'],
    ['ALTER TABLE t RENAME TO u', 'a record can\'t be renamed yet'],
    ['ALTER TABLE t ADD a INT AFTER b', 'FIRST and AFTER aren\'t supported: a new field goes last'],
    ['ALTER TABLE __RECORDS ADD a INT', '__RECORDS is reserved'],
    ['ALTER TABLE t', 'Expected: alter table <record> add [column]'],
    ['DROP TABLE a, b', 'drop table drops one record at a time']
  ])('%s', (sql, message) => {
    expect(() => parser(sql)).toThrow(message)
  })
})

describe('using a record made with create table', () => {
  test('a field left out is null, unless it is not null or has a default', async () => {
    await query('CREATE TABLE tasks (_id string auto PRIMARY KEY, title VARCHAR(20) NOT NULL, note TEXT, points INT DEFAULT 1)')
    expect(await run("INSERT INTO tasks (title) VALUES ('Paint')")).toEqual([{ _id: expect.any(String), title: 'Paint', note: null, points: 1 }])
    await expect(query("INSERT INTO tasks (note) VALUES ('x')")).rejects.toThrow('title')
    await expect(query('INSERT INTO tasks (title) VALUES (NULL)')).rejects.toThrow('null')
    expect(await run('SELECT title FROM tasks WHERE note IS NULL')).toEqual([{ title: 'Paint' }])
  })

  test('its keys work, and the whole life of a table reads as SQL', async () => {
    await query('CREATE TABLE lists (_id INT PRIMARY KEY, name VARCHAR(20) UNIQUE); CREATE TABLE tasks (_id INT PRIMARY KEY, list_id INT REFERENCES lists (_id))')
    await query("INSERT INTO lists (_id, name) VALUES (1, 'Home'), (2, NULL), (3, NULL); INSERT INTO tasks (_id, list_id) VALUES (1, 1), (2, NULL)")
    await expect(query("INSERT INTO lists (_id, name) VALUES (4, 'Home')")).rejects.toThrow()
    await expect(query('INSERT INTO tasks (_id, list_id) VALUES (3, 9)')).rejects.toThrow()
    await expect(query('DELETE FROM lists WHERE _id = 1')).rejects.toThrow()
    await expect(query('DROP TABLE lists')).rejects.toThrow('tasks.list_id references it')
    expect(await run('SHOW TABLES')).toEqual(['lists', 'tasks'])
    await query('ALTER TABLE tasks ADD COLUMN done BOOL NOT NULL DEFAULT FALSE; ALTER TABLE tasks ADD note TEXT; ALTER TABLE tasks RENAME COLUMN note TO comment')
    expect(await run('SELECT * FROM tasks ORDER BY _id')).toEqual([{ _id: 1, list_id: 1, done: false, comment: null }, { _id: 2, list_id: null, done: false, comment: null }])
    await query('ALTER TABLE tasks DROP COLUMN comment; DROP TABLE tasks; DROP TABLE lists; DROP TABLE IF EXISTS lists')
    expect(await run('SHOW TABLES')).toEqual([])
  })
})
