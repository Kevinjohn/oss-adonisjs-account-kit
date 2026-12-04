import { RuntimeException } from '@adonisjs/core/exceptions'
import { randomUUID } from 'node:crypto'
import { link, mkdir, realpath, rename, stat, writeFile } from 'node:fs/promises'
import fsPromises from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SetupFileChange, SetupPlan } from './types.ts'
import { E_ACCOUNT_KIT_SETUP_APPLY_INTERRUPTED } from '../errors.ts'
import { readRegularFile, requireSafeSetupPath } from './safe_path.ts'
import { readMigrationNames } from './migration_paths.ts'
import { matchesAccountKitMigration } from './migration_definitions.ts'
import { pendingSetupChoicesPath, savedSetupChoicesPath, serializeSetupChoices } from './changes.ts'

type FilePublication = { kind: 'published' } | { kind: 'failed'; error: unknown }

function formatFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function combineFailures(failures: unknown[], message: string): unknown {
  if (failures.length === 1) return failures[0]
  return new AggregateError(
    failures,
    `${message}: ${failures.map(formatFailureMessage).join('; ')}`,
    {
      cause: failures[0],
    }
  )
}

/** A same-name migration added after planning would be duplicated by the planned one. */
async function assertMigrationsStillMissing(root: string, changes: SetupFileChange[]) {
  const listings = new Map<string, string[]>()
  for (const { path, action, migration } of changes) {
    if (!migration || action !== 'create') continue
    const { directory, name } = migration
    let files = listings.get(directory)
    if (!files) {
      files = await readMigrationNames(root, directory)
      listings.set(directory, files)
    }
    const existing = files.find(
      (file) => matchesAccountKitMigration(file, name) && `${directory}/${file}` !== path
    )
    if (existing !== undefined)
      throw new RuntimeException(
        `Setup conflict at ${path}: ${directory}/${existing} already provides ${name}; rerun setup to plan from it`
      )
  }
}

async function assertNoConflict(
  root: string,
  change: SetupFileChange
): Promise<'create' | 'update' | 'unchanged'> {
  const existing = await readRegularFile(root, change.path)
  if (existing === null) {
    if (change.action !== 'create')
      throw new RuntimeException(`Setup conflict at ${change.path}: application file disappeared`)
    return 'create'
  }
  if (existing === change.content) return 'unchanged'
  if (change.action === 'update' && existing === change.expected) return 'update'
  throw new RuntimeException(
    `Setup conflict at ${change.path}: existing file differs; resolve manually before retry`
  )
}

/**
 * Apply under a project lock. The caller must keep other editors out of this workspace.
 *
 * @throws {AggregateError} If publication and cleanup both fail, or multiple cleanup steps fail.
 */
export async function applySetup(
  root: string,
  plan: SetupPlan,
  options: { beforePublish?: (temporary: string, destination: string) => Promise<void> } = {}
): Promise<string[]> {
  root = await realpath(root)
  if (plan.preview)
    throw new RuntimeException('Setup is in preview mode; pass --apply to write files')
  const blocking = plan.diagnostics.filter((item) => item.severity === 'error')
  if (blocking.length)
    throw new RuntimeException(
      `Setup has blocking diagnostics: ${blocking.map((item) => item.field).join(', ')}`
    )
  // Keep the old ownership baseline available until every dependent file is published.
  const changes = [
    ...plan.changes.filter(({ path }) => path !== savedSetupChoicesPath),
    ...plan.changes.filter(({ path }) => path === savedSetupChoicesPath),
  ]
  for (const change of changes) await assertNoConflict(root, change)
  const lockPath = join(root, '.account-kit-setup.lock')
  let lock
  try {
    lock = await fsPromises.open(lockPath, 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new RuntimeException(
        `Setup is already applying or was interrupted; inspect and remove ${lockPath} before retrying`
      )
    throw error
  }
  const written: string[] = []
  const failures: unknown[] = []
  let publication: 'interrupted' | 'complete' = 'complete'
  let pending: string | null = null
  let hadPending = false
  try {
    await lock.writeFile(`${process.pid} ${new Date().toISOString()}\n`)
    for (const change of changes) await assertNoConflict(root, change)
    await assertMigrationsStillMissing(root, changes)
    // Record the target before the first publish so an interrupted run can be finished, not misread.
    await mkdir(dirname(await requireSafeSetupPath(root, pendingSetupChoicesPath)), {
      recursive: true,
    })
    hadPending = (await readRegularFile(root, pendingSetupChoicesPath)) !== null
    pending = await requireSafeSetupPath(root, pendingSetupChoicesPath)
    // Exclusive creation never follows a planted link; a stale record from the same choices goes.
    await fsPromises.rm(pending, { force: true })
    await writeFile(pending, serializeSetupChoices(plan.choices), { flag: 'wx', mode: 0o644 })
    for (const change of changes) {
      const path = await requireSafeSetupPath(root, change.path)
      const action = await assertNoConflict(root, change)
      if (action === 'unchanged') continue
      // Following a temporary cleanup failure, verify unchanged destinations but leave any
      // remaining writes for the retry. A failure after the last write is cleanup alone.
      if (failures.length) {
        publication = 'interrupted'
        break
      }
      await mkdir(dirname(path), { recursive: true })
      await requireSafeSetupPath(root, change.path)
      const temp = `${path}.account-kit-${process.pid}-${randomUUID()}.tmp`
      let file: FilePublication
      try {
        const oldStat = action === 'update' ? await stat(path) : null
        const mode = oldStat?.mode ?? 0o644
        await writeFile(temp, change.content, { flag: 'wx', mode })
        await assertNoConflict(root, change)
        await options.beforePublish?.(temp, path)
        if (action === 'create') await link(temp, path)
        else await rename(temp, path)
        written.push(change.path)
        file = { kind: 'published' }
      } catch (error) {
        file = { kind: 'failed', error }
      }
      const fileFailures = file.kind === 'failed' ? [file.error] : []
      try {
        await fsPromises.rm(temp, { force: true })
      } catch (error) {
        fileFailures.push(error)
      }
      if (file.kind === 'failed')
        throw combineFailures(fileFailures, `Setup could not publish or clean up ${change.path}`)
      failures.push(...fileFailures)
    }
  } catch (error) {
    failures.unshift(error)
    publication = 'interrupted'
  }
  // The saved choices are published, or nothing was (and no earlier interrupted run left a pending
  // record), so the pending record has served its purpose.
  if (pending !== null && (publication === 'complete' || (!written.length && !hadPending))) {
    try {
      await fsPromises.rm(pending, { force: true })
    } catch (error) {
      failures.push(error)
    }
  }

  try {
    await lock.close()
  } catch (error) {
    failures.push(error)
  }
  try {
    await fsPromises.rm(lockPath, { force: true })
  } catch (error) {
    failures.push(error)
  }

  if (failures.length) {
    const failure = combineFailures(
      failures,
      publication === 'complete'
        ? 'Setup cleanup failed after publication'
        : 'Setup and cleanup failed'
    )
    if (publication === 'interrupted' && written.length)
      throw new E_ACCOUNT_KIT_SETUP_APPLY_INTERRUPTED(written, failure)
    throw failure
  }
  return written
}
