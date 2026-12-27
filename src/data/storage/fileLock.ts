import { nodeFiles } from './nodeFiles'
import { getSetting } from '../utilities/config'

/** The lock's file, in the folder it's for. Not a .json file, so nothing takes it for a record. */
const lockName = '__lock'

/** Whether a file in the database folder is its lock, or the one for cleaning up (see removeLeftLock). */
export const isLockFile = (name: string): boolean => name === lockName || name.startsWith(`${lockName}.`)

/** How often a program shows that it still has a lock, by touching its file. */
const touchEvery = 3000

/** A lock whose file hasn't been touched for this long was left behind. */
const leftAfter = 15000

/** Who has a lock, as its file says. */
type LockOwner = { id: string, pid: number, host: string, taken: number }

export type FileLock = {
  folder: string
  // Throw when another program has taken the lock over, so nothing may be written any more
  assertHeld: () => Promise<void>
  release: () => Promise<void>
}

const wait = (milliseconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, milliseconds))

const errorCode = (error: unknown): string | undefined => (error as { code?: string })?.code

/** The lock's owner: null when there's no lock, and undefined when its file isn't readable yet (it's being written). */
const readOwner = async (path: string): Promise<LockOwner | null | undefined> => {
  let text: string
  try {
    text = await nodeFiles().readFile(path, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    return undefined
  }
}

/**
 * Whether a lock's program is certainly gone: on this machine, one that isn't running, or one from before this program
 * started that had the same number (a container's program is number 1 every time it starts).
 */
const isGone = ({ pid, host, taken }: LockOwner): boolean => {
  if (host !== require('os').hostname()) {
    return false
  }
  if (pid === process.pid) {
    return taken < Date.now() - process.uptime() * 1000
  }
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    // EPERM: it runs, as another user
    return errorCode(error) === 'ESRCH'
  }
}

/** Create the lock's file, which only one program can: false when there is one already. */
const createLock = async (path: string, owner: LockOwner | undefined): Promise<boolean> => {
  try {
    await nodeFiles().writeFile(path, JSON.stringify(owner) ?? '', { flag: 'wx' })
    return true
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return false
    }
    throw error
  }
}

/**
 * Remove a lock that was left behind. One program does this at a time, with a second small lock: otherwise the slower of
 * two would remove the new lock the faster one just took. That second lock can be left behind too, in the moment it's
 * there; it's removed when it's older than any cleaning up takes. Should two still meet, the one whose lock is gone finds
 * out before it saves anything (see assertHeld).
 * @param path
 * @param id - The lock left behind; undefined for a file that never became readable.
 */
const removeLeftLock = async (path: string, id: string | undefined): Promise<void> => {
  const files = nodeFiles()
  const cleaning = `${path}.cleaning`
  if (!await createLock(cleaning, undefined)) {
    const since: number = await files.stat(cleaning).then(({ mtimeMs }) => mtimeMs, () => Date.now())
    if (Date.now() - since > leftAfter) {
      await files.rm(cleaning, { force: true })
    }
    return
  }
  try {
    const now = await readOwner(path)
    if (now !== null && now?.id === id) {
      await files.rm(path, { force: true })
    }
  } finally {
    await files.rm(cleaning, { force: true })
  }
}

/**
 * Take the lock of a folder, waiting for a program that has it. A lock whose program is gone is taken over: at once when
 * that's certain (see isGone), otherwise when its file hasn't been touched for a while.
 * @param folder - Made when it doesn't exist, and removed again when it's still empty at the end.
 * @param isNeeded - Checked while waiting: the lock isn't taken when it's no longer needed.
 * @returns The lock, or undefined when it wasn't needed any more.
 * @throws {Error} When another program keeps the lock longer than the lockTimeout setting.
 */
export const takeFileLock = async (folder: string, isNeeded: () => boolean = () => true): Promise<FileLock | undefined> => {
  const files = nodeFiles()
  const { dirname, join, resolve } = require('path')
  // Absolute, so the lock is still found should the program change its working folder
  const absolute: string = resolve(folder)
  const path: string = join(absolute, lockName)
  const firstMade: string | undefined = await files.mkdir(absolute, { recursive: true })
  const owner: LockOwner = { id: crypto.randomUUID(), pid: process.pid, host: require('os').hostname(), taken: Date.now() }
  const started = performance.now()
  const timeout = getSetting('lockTimeout', 20000)
  let seen: { touched: number | undefined, since: number } = { touched: undefined, since: started }
  while (!await createLock(path, owner)) {
    if (!isNeeded()) {
      return undefined
    }
    const other = await readOwner(path)
    if (other === null) {
      continue
    }
    // Measured by how long it stays the same here, since another machine's clock can be off
    const touched: number | undefined = await files.stat(path).then(({ mtimeMs }) => mtimeMs, () => undefined)
    if (touched !== seen.touched) {
      seen = { touched, since: performance.now() }
    }
    if ((other && isGone(other)) || performance.now() - seen.since > leftAfter) {
      await removeLeftLock(path, other?.id)
      if (await createLock(path, owner)) {
        break
      }
    }
    if (performance.now() - started > timeout) {
      throw new Error(`Another program is writing to ${folder}${other ? ` (process ${other.pid} on ${other.host}, since ${new Date(other.taken).toISOString()})` : ''}: ` +
        `waited ${timeout / 1000} seconds. Try again when it's done, or wait longer with configure({ lockTimeout })`)
    }
    await wait(5 + Math.random() * 20)
  }

  const isHeld = async (): Promise<boolean> => (await readOwner(path))?.id === owner.id
  const touching = setInterval(() => {
    const now = new Date()
    files.utimes(path, now, now).catch(() => undefined)
  }, touchEvery)
  // Never what keeps a program running
  touching.unref()
  return {
    folder,
    assertHeld: async () => {
      if (!await isHeld()) {
        throw new Error(`Nothing was saved: another program took over the lock on ${folder}, because this one didn't answer for a while. Try again`)
      }
    },
    release: async () => {
      clearInterval(touching)
      if (await isHeld()) {
        await files.rm(path, { force: true })
      }
      // The folders made for the lock, when nothing was written: rmdir only removes an empty one
      let made: string | undefined = firstMade && absolute
      while (made?.startsWith(firstMade)) {
        made = await files.rmdir(made).then(() => dirname(made), () => undefined)
      }
    }
  }
}
