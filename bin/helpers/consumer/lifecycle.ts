// Run-wide state the harness entry point needs before, and regardless of, the settings loading.
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** The first SIGINT or SIGTERM the run received; commands are not started after it. */
export const interruption: { signal?: NodeJS.Signals } = {}

export function throwIfInterrupted() {
  if (interruption.signal) throw new Error(`Interrupted by ${interruption.signal}`)
}

/**
 * Lets a signal received during a synchronous command reach its handler, then checks for it.
 * The handler runs in the next poll phase, which the second immediate waits past.
 */
export async function interruptionPoint() {
  for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setImmediate(resolve))
  throwIfInterrupted()
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The process id a lock directory's owner file names, or 0 when it is missing or unreadable. */
async function lockOwner(lock: string) {
  const owner = Number(await readFile(join(lock, 'owner'), 'utf8').catch(() => ''))
  return Number.isInteger(owner) && owner > 0 ? owner : 0
}

/**
 * Removes the stale lock `path` while holding `${path}.takeover`. Under it, a lock that names an
 * exited process cannot change, because a lock is only installed where `path` is absent and only
 * a takeover holder removes one. The lock is renamed out of `path` before it is deleted, so no
 * racer can install into a half-deleted directory. Returns false while another racer holds it.
 */
async function removeStaleLock(path: string) {
  const takeover = `${path}.takeover`
  try {
    await mkdir(takeover)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try {
    const owner = await lockOwner(path)
    if (owner && !isRunning(owner)) {
      const claimed = join(takeover, 'stale')
      await rename(path, claimed)
      await rm(claimed, { recursive: true, force: true })
    }
    return true
  } finally {
    await rm(takeover, { recursive: true, force: true })
  }
}

/**
 * Takes the lock directory `path` for this process and returns its release. The owner file is
 * written before the directory is renamed into place, so a held lock always names its process;
 * a lock whose process has exited is removed through `removeStaleLock` and taken.
 */
export async function acquireLock(path: string, holder: string): Promise<() => Promise<void>> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const staging = await mkdtemp(`${path}.`)
    await writeFile(join(staging, 'owner'), String(process.pid))
    try {
      await rename(staging, path)
      // Released the same way a stale lock is removed: renamed out of `path`, then deleted.
      return async () => {
        await rename(path, staging)
        await rm(staging, { recursive: true, force: true })
      }
    } catch (error) {
      await rm(staging, { recursive: true, force: true })
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error
    }
    const owner = await lockOwner(path)
    if (owner && isRunning(owner)) throw new Error(`${path} is held by process ${owner}: ${holder}`)
    if (owner && !(await removeStaleLock(path))) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  throw new Error(`Could not take ${path}; remove ${path}.takeover if no consumer run is active`)
}

/**
 * An error's stack, followed by every nested error and cause, indented, so a combined consumer
 * and cleanup failure keeps each underlying diagnostic.
 */
export function describeError(error: unknown, depth = 0): string {
  const indent = '  '.repeat(depth)
  if (!(error instanceof Error)) return indent + String(error)
  const lines = [(error.stack ?? error.message).replaceAll('\n', '\n' + indent)]
  const nested = error instanceof AggregateError ? [...error.errors] : []
  if (error.cause !== undefined) nested.push(error.cause)
  return [indent + lines[0], ...nested.map((entry) => describeError(entry, depth + 1))].join('\n')
}
