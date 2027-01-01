import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireLock } from '../../bin/helpers/consumer/lifecycle.ts'

const root = join(import.meta.dirname, '../..')

test('the managed PostgreSQL lock refuses a live holder and takes over an exited one', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'consumer-lock-'))
  const lock = join(directory, 'consumer-pg.lock')
  try {
    const release = await acquireLock(lock, 'another run')
    assert.equal(await readFile(join(lock, 'owner'), 'utf8'), String(process.pid))
    await assert.rejects(
      acquireLock(lock, 'another run'),
      new RegExp(`is held by process ${process.pid}: another run`)
    )
    await release()
    assert.equal(existsSync(lock), false)

    const exited = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], {
      encoding: 'utf8',
    })
    await mkdir(lock)
    await writeFile(join(lock, 'owner'), exited.stdout.trim())
    const takeOver = await acquireLock(lock, 'another run')
    assert.equal(await readFile(join(lock, 'owner'), 'utf8'), String(process.pid))
    await takeOver()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

// Keep the winner alive until every contender has tried. Once it exits, another
// process is entitled to take over its lock, even within the same round.
const racer = `
const [lock] = process.argv.slice(1)
const { acquireLock } = await import(${JSON.stringify(join(root, 'bin/helpers/consumer/lifecycle.ts'))})
let outcome = 'held'
try {
  await acquireLock(lock, 'race')
} catch (error) {
  if (!/is held by process/.test(error.message)) throw error
  outcome = 'refused'
}
process.send(outcome)
await new Promise((resolve) => process.once('disconnect', resolve))
`

async function raceForLock(lock: string, round: number) {
  const racers = Array.from({ length: 6 }, () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', racer, lock], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    const exit = once(child, 'exit')
    const result = Promise.race([
      once(child, 'message').then(([outcome]) => outcome),
      exit.then(([code, signal]) => `exited before reporting: ${signal ?? code}`),
    ])
    return { child, result, exit }
  })
  try {
    const outcomes = await Promise.all(racers.map(({ result }) => result))
    assert.deepEqual(
      outcomes.toSorted(),
      ['held', 'refused', 'refused', 'refused', 'refused', 'refused'],
      `round ${round}: ${outcomes.join(', ')}`
    )
    const winner = racers[outcomes.indexOf('held')].child
    assert.equal(await readFile(join(lock, 'owner'), 'utf8'), String(winner.pid))
  } finally {
    for (const { child } of racers) {
      if (child.connected) child.disconnect()
    }
    await Promise.all(racers.map(({ exit }) => exit))
  }
  for (const { child } of racers) assert.equal(child.exitCode, 0)
}

test('processes racing for one stale lock leave exactly one holder', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'consumer-lock-race-'))
  const lock = join(directory, 'consumer-pg.lock')
  const exited = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], {
    encoding: 'utf8',
  }).stdout.trim()
  try {
    // Separate processes, because the race is between their filesystem calls; each round
    // interleaves differently, and removing the shared path blindly loses a lock in most.
    for (let round = 0; round < 12; round++) {
      await rm(lock, { recursive: true, force: true })
      await mkdir(lock)
      await writeFile(join(lock, 'owner'), exited)
      await raceForLock(lock, round)
    }
    const leftovers = await readdir(directory)
    assert.deepEqual(leftovers, ['consumer-pg.lock'], 'a stale lock or staging directory was left')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}).timeout(30_000)

/**
 * Runs the harness with a `pnpm` stand-in that logs its arguments and sends SIGINT to the
 * harness at `interruptAt` (`version` or `start`), as Ctrl-C does while a command runs.
 */
function interruptedRun(interruptAt: string, args: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'consumer-interrupted-'))
  const pnpmLog = join(directory, 'pnpm.log')
  const commandDirectory = join(directory, 'bin')
  const candidate = join(directory, 'candidate.tgz')
  const lock = join(directory, 'consumer-pg.lock')
  writeFileSync(candidate, 'not installed')
  spawnSync('mkdir', [commandDirectory])
  writeFileSync(
    join(commandDirectory, 'pnpm'),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${pnpmLog}'
case "$*" in
  --version) [ '${interruptAt}' = version ] && kill -INT "$PPID"; echo 11.23.0;;
  *pg:start*)
    [ -d '${lock}' ] && echo 'lock held' >> '${pnpmLog}'
    [ '${interruptAt}' = start ] && kill -INT "$PPID"; echo 'server started';;
esac
exit 0
`
  )
  chmodSync(join(commandDirectory, 'pnpm'), 0o755)
  const evidencePath = join(directory, 'evidence.json')
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    TMPDIR: directory,
    CONSUMER_EVIDENCE_PATH: evidencePath,
    CONSUMER_PG_LOCK: lock,
    PATH: `${commandDirectory}:${process.env.PATH ?? ''}`,
  }
  delete environment.CONSUMER_PG_EXTERNAL
  const result = spawnSync(
    process.execPath,
    [
      '--import=@poppinss/ts-exec',
      join(root, 'bin/test_consumer.ts'),
      `--candidate-tarball=${candidate}`,
      ...args,
    ],
    { cwd: root, encoding: 'utf8', env: environment, timeout: 60_000 }
  )
  try {
    return {
      result,
      evidence: JSON.parse(readFileSync(evidencePath, 'utf8')),
      pnpm: readFileSync(pnpmLog, 'utf8').trim().split('\n'),
      lockLeft: existsSync(lock),
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('an interrupted run starts no further commands and exits 130', () => {
  const { result, evidence, pnpm } = interruptedRun('version', [
    '--profile=floor',
    '--database=sqlite',
  ])
  assert.equal(result.status, 130, result.stdout + result.stderr)
  assert.equal(evidence.status, 'failed')
  assert.match(evidence.error, /Interrupted by SIGINT/)
  assert.deepEqual(pnpm, ['--version'])
})

test('an interrupted managed run stops the cluster it started and releases its lock', () => {
  const { result, evidence, pnpm, lockLeft } = interruptedRun('start', [
    '--profile=floor',
    '--database=pg',
  ])
  assert.equal(result.status, 130, result.stdout + result.stderr)
  assert.match(evidence.error, /Interrupted by SIGINT/)
  assert.deepEqual(pnpm, [
    '--version',
    '--config.verify-deps-before-run=false run pg:start',
    'lock held',
    '--config.verify-deps-before-run=false run pg:stop',
  ])
  assert.equal(lockLeft, false)
})

test('combined failures keep every nested diagnostic', async () => {
  const { describeError } = await import('../../bin/helpers/consumer/lifecycle.ts')
  const operation = new Error('consumer tests failed')
  const drop = new Error('drop refused', { cause: new Error('permission denied for database') })
  const combined = new AggregateError(
    [operation, drop],
    'Could not drop consumer database account_kit_consumer_0123456789abcdef'
  )
  const text = describeError(combined)
  for (const expected of [
    'Could not drop consumer database account_kit_consumer_0123456789abcdef',
    '  Error: consumer tests failed',
    '  Error: drop refused',
    '    Error: permission denied for database',
  ])
    assert.ok(text.includes(expected), `${expected} missing from:\n${text}`)
  assert.equal(describeError('plain'), 'plain')
})
