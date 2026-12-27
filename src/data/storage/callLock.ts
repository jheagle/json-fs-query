import { FileLock, takeFileLock } from './fileLock'
import { clearReadCache } from './readCache'

// Calls run one at a time in a program (see withDatabaseLock), so there's one lock at most
let held: FileLock | undefined
let callRunning = false

/** Let go of the lock across programs, if this one has it. */
export const releaseLock = async (): Promise<void> => {
  const lock = held
  held = undefined
  await lock?.release()
}

/**
 * Hold the lock across programs on a folder while `task` writes to it. It's taken by the first statement of a call that
 * writes, and kept until the call ends (see withCallLock): a call of many inserts takes it once, and can go on using what
 * it has read. What was read before the lock was there is forgotten, since another program may have changed it.
 *
 * One lock is held at a time, so two programs can't each wait for the other's: a call that goes on in another database
 * (`use`) lets go of the first one.
 * @param folder - Where the database is (see storagePath).
 * @param task - Gets a check that the lock is still ours, to run before anything is saved.
 * @param onTaken - Runs when the lock was just taken, before the task.
 */
export const withFileLock = async <T>(
  folder: string,
  task: (assertHeld: () => Promise<void>) => Promise<T>,
  onTaken?: () => Promise<void>
): Promise<T> => {
  if (held?.folder !== folder) {
    await releaseLock()
    held = await takeFileLock(folder)
    clearReadCache()
    try {
      await onTaken?.()
    } catch (error) {
      await releaseLock()
      throw error
    }
  }
  try {
    return await task(held.assertHeld)
  } finally {
    if (!callRunning) {
      await releaseLock()
    }
  }
}

/**
 * Run a call, and let go at its end of the lock its statements took.
 * @param task
 */
export const withCallLock = async <T>(task: () => Promise<T>): Promise<T> => {
  callRunning = true
  try {
    return await task()
  } finally {
    callRunning = false
    await releaseLock()
  }
}
