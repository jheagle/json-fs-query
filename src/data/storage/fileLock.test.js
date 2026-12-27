import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { setUp } from 'test-filesystem'
import { create, query } from '../../index'
import { configure } from '../utilities/config'
import { withDatabaseLock } from '../utilities/databaseLock'
import { runQuery } from '../utilities/runQuery'
import { parser } from '../queries/parser'
import { takeFileLock } from './fileLock'
import { withWriteSet } from './index'

const databasePath = 'file-lock-database/'
const lockPath = `${databasePath}__lock`
setUp.setDefaults(databasePath)

beforeEach(async () => {
  configure({ databasePath, lockTimeout: 300 })
  await setUp.beforeEach()
})
afterEach(async () => {
  jest.restoreAllMocks()
  configure({ databasePath, databasesPath: undefined, database: undefined })
  await setUp.afterEach()
})

const run = async text => (await query(text)).at(-1)
const createTable = () => query('create t (_id string, by string, primary key (_id), index (by))')
const leaveLock = owner => {
  mkdirSync(databasePath, { recursive: true })
  writeFileSync(lockPath, typeof owner === 'string' ? owner : JSON.stringify({ id: 'other', pid: process.ppid, host: hostname(), taken: Date.now(), ...owner }))
}
/** The number of a program that has ended. */
const endedPid = () => new Promise(resolve => {
  const child = spawn(process.execPath, ['-e', ''])
  child.on('exit', () => resolve(child.pid))
})

describe('several programs writing one database', () => {
  let folder
  let program
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'json-fs-query-lock-'))
    program = join(folder, 'library.cjs')
    buildSync({ entryPoints: ['src/index.ts'], bundle: true, platform: 'node', outfile: program, logLevel: 'error' })
  })
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  const start = script => {
    const child = spawn(process.execPath, ['-e', `const { configure, query } = require(${JSON.stringify(program)}); configure({ databasePath: ${JSON.stringify(databasePath)} }); (async () => { ${script} })().catch(error => { console.error(error.message); process.exit(1) })`])
    let output = ''
    child.stdout.on('data', text => { output += text })
    child.stderr.on('data', text => { output += text })
    return { child, ended: new Promise(resolve => child.on('exit', code => resolve({ code, output }))) }
  }

  test('no row is lost, and every index has them all', async () => {
    await createTable()
    const ended = await Promise.all(['a', 'b', 'c', 'd'].map(name =>
      start(`for (let i = 0; i < 20; i++) await query("insert t values _id = '${name}" + i + "', by = '${name}'")`).ended))
    expect(ended).toEqual(Array(4).fill({ code: 0, output: '' }))
    expect(await run('read t')).toHaveLength(80)
    for (const name of ['a', 'b', 'c', 'd']) {
      expect(await run(`read t where by = '${name}'`)).toHaveLength(20)
    }
    expect(existsSync(lockPath)).toBe(false)
  }, 20000)

  test('one unique value goes in once', async () => {
    await createTable()
    const ended = await Promise.all(Array.from({ length: 4 }, () => start("await query(\"insert t values _id = 'same', by = 'x'\")").ended))
    expect(ended.map(({ code }) => code).sort()).toEqual([0, 1, 1, 1])
    expect(await run('read t')).toHaveLength(1)
  }, 20000)

  test('a program that is killed while it has the lock does not stop the others', async () => {
    await createTable()
    const { child, ended } = start(`
      const fs = require('fs/promises'); const rename = fs.rename
      fs.rename = () => { console.log('saving'); return new Promise(() => setInterval(() => {}, 1000)) }
      await query("insert t values _id = 'never', by = 'x'")`)
    await new Promise(resolve => child.stdout.once('data', resolve))
    expect(existsSync(lockPath)).toBe(true)
    child.kill('SIGKILL')
    await ended
    await query("insert t values _id = 'next', by = 'x'")
    expect((await run('read t')).map(({ _id }) => _id)).toEqual(['next'])
    expect(existsSync(lockPath)).toBe(false)
  }, 20000)
})

describe('a call that writes', () => {
  test('waits for another program, then says who has the lock and what to do', async () => {
    await createTable()
    leaveLock({})
    await expect(query("insert t values _id = '1', by = 'x'")).rejects.toThrow(
      new RegExp(`Another program is writing to ${databasePath} \\(process ${process.ppid} on .*waited 0\\.3 seconds.*lockTimeout`))
    setTimeout(() => rmSync(lockPath), 60)
    await query("insert t values _id = '1', by = 'x'")
    expect(await run('read t')).toHaveLength(1)
  })

  test('takes over from a program that ended, and from one with its own number before it started', async () => {
    await createTable()
    leaveLock({ pid: await endedPid() })
    await query("insert t values _id = '1', by = 'x'")
    leaveLock({ pid: process.pid, taken: Date.now() - process.uptime() * 1000 - 5000 })
    await query("insert t values _id = '2', by = 'x'")
    expect(await run('read t')).toHaveLength(2)
    expect(readdirSync(databasePath).filter(name => name.startsWith('__lock'))).toEqual([])
  })

  test.each([['on another machine', { host: 'elsewhere' }], ['that never got its text', '']])('takes over a lock %s once nothing has touched it for a while', async (_, owner) => {
    configure({ lockTimeout: 60000 })
    await createTable()
    leaveLock(owner)
    // Ten seconds go by each time the clock is read
    let now = 0
    jest.spyOn(performance, 'now').mockImplementation(() => { now += 10000; return now })
    await query("insert t values _id = '1', by = 'x'")
    expect(await run('read t')).toHaveLength(1)
  })

  test('leaves cleaning up to the program that is doing it, unless that one is gone too', async () => {
    await createTable()
    const pid = await endedPid()
    leaveLock({ pid })
    writeFileSync(`${lockPath}.cleaning`, '')
    await expect(query("insert t values _id = '1', by = 'x'")).rejects.toThrow('Another program is writing')
    utimesSync(`${lockPath}.cleaning`, new Date(0), new Date(0))
    await query("insert t values _id = '1', by = 'x'")
    expect(readdirSync(databasePath).filter(name => name.startsWith('__lock'))).toEqual([])
  })

  test('saves nothing when another program took its lock over', async () => {
    await createTable()
    await expect(withWriteSet(async () => {
      await runQuery(parser("insert t values _id = '1', by = 'x'")[0])
      leaveLock({})
    })).rejects.toThrow('Nothing was saved: another program took over the lock')
    // It isn't ours any more, so it stays
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).id).toBe('other')
    rmSync(lockPath)
    expect(await run('read t')).toEqual([])
  })

  test('forgets what it read before it had the lock', async () => {
    await createTable()
    await withDatabaseLock(async () => {
      const read = async () => (await runQuery(parser('read t')[0])).t
      expect(await read()).toEqual([])
      // Another program's insert, with the read above still remembered
      const other = JSON.parse(readFileSync(`${databasePath}t.json`, 'utf8'))
      writeFileSync(`${databasePath}t/other.json`, JSON.stringify({ _id: 'other', by: 'y' }))
      writeFileSync(`${databasePath}t.json`, JSON.stringify({ ...other, entries: ['other.json'] }))
      await withWriteSet(() => runQuery(parser("insert t values _id = '1', by = 'x'")[0]))
      expect((await read()).map(({ _id }) => _id)).toEqual(['other', '1'])
    })
  })

  test('lets go of the lock when it fails, and makes no folder for a database that is not there', async () => {
    await createTable()
    await expect(query('insert t values nope = 1')).rejects.toThrow()
    expect(existsSync(lockPath)).toBe(false)
    configure({ databasePath: `${databasePath}not/there/` })
    await expect(query('insert t values _id = 1')).rejects.toThrow('Record "t" doesn\'t exist')
    expect(existsSync(`${databasePath}not`)).toBe(false)
    configure({ databasePath: `${databasePath}not/there/` })
    await create('t', [{ name: '_id', type: 'int' }])
    expect(existsSync(`${databasePath}not/there/t.json`)).toBe(true)
  })

  test('takes the lock once for all its queries', async () => {
    await createTable()
    const writeFile = jest.spyOn(require('fs/promises'), 'writeFile')
    await query("insert t values _id = '1', by = 'x'; read t; begin; insert t values _id = '2', by = 'x'; read t; commit; delete t where _id = '1'")
    expect(writeFile.mock.calls.filter(([location]) => location === resolve(lockPath))).toHaveLength(1)
  })
})

test('a call that only reads needs no lock, so a folder nobody can write to works', async () => {
  await createTable()
  await query("insert t values _id = '1', by = 'x'")
  leaveLock({})
  const writeFile = jest.spyOn(require('fs/promises'), 'writeFile')
  chmodSync(databasePath, 0o555)
  try {
    expect(await run('begin; read t; describe t; show records; commit; read t')).toHaveLength(1)
  } finally {
    chmodSync(databasePath, 0o755)
  }
  expect(writeFile).not.toHaveBeenCalled()
})

test('the list of databases has a lock of its own, and each database too', async () => {
  configure({ databasesPath: `${databasePath}all/` })
  const folders = []
  const writeFile = require('fs/promises').writeFile
  jest.spyOn(require('fs/promises'), 'writeFile').mockImplementation((location, ...rest) => {
    if (String(location).endsWith('__lock')) {
      folders.push(String(location).slice(resolve(databasePath).length))
      // Never two at once, or two programs could each wait for the other
      expect(readdirSync(databasePath, { recursive: true }).filter(name => name.endsWith('__lock'))).toEqual([])
    }
    return writeFile(location, ...rest)
  })
  await query('create database one; create database two; use one; create t (_id int); use two; create t (_id int); drop database one')
  expect(folders).toEqual(['/all/__lock', '/all/one/__lock', '/all/two/__lock', '/all/__lock'])
})

test('two takers of one lock never have it together', async () => {
  let inside = 0
  await Promise.all(Array.from({ length: 8 }, async () => {
    configure({ lockTimeout: 5000 })
    const lock = await takeFileLock(databasePath)
    inside++
    expect(inside).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 3))
    inside--
    await lock.release()
  }))
})
