#!/usr/bin/env node

import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  acquireLock,
  describeError as errorMessage,
  interruption,
  interruptionPoint,
} from './helpers/consumer/lifecycle.ts'
import type { ConsumerCell } from './helpers/consumer/settings.ts'
import {
  readSuiteArchives,
  requireSuiteInputs,
  assertCandidatePath,
  verifyCandidate,
  writeSuiteEvidence,
} from './helpers/consumer/suite_artifacts.ts'

interface CommandRecord {
  command: string
  args: string[]
  cwd: string
  exitCode: number | null
}

interface LogRecord {
  command: string
  text: string
}

interface ConsumerEvidence {
  revision: string
  sourceChanges: string
  candidateRevision: string | null
  runtime: string
  packageManager: string
  profile: string
  database: string
  userIdType: string
  usersTable: string
  prepareOnly: boolean
  mode: string
  commands: CommandRecord[]
  runs: unknown[]
  status: 'incomplete' | 'failed' | 'passed'
  candidateTarball?: string
  candidateSha256?: string
  error?: string
  logs?: LogRecord[]
}

function option(name: string, fallback: string): string
function option(name: string, fallback?: string): string | undefined
function option(name: string, fallback?: string) {
  const prefix = '--' + name + '='
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? fallback
}

const secret = process.env.DB_PASSWORD ?? ''
const redact = (value: unknown) => {
  const text = String(value)
  return secret ? text.split(secret).join('[REDACTED]') : text
}

function redactStrings(value: unknown): unknown {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map(redactStrings)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactStrings(entry)])
    )
  }
  return value
}

/** Values the harness selects or computes; a short password must not rewrite them. */
const ownedFields = [
  'status',
  'profile',
  'database',
  'userIdType',
  'usersTable',
  'prepareOnly',
  'mode',
  'runtime',
  'candidateSha256',
] as const

function redactedEvidence(value: ConsumerEvidence): ConsumerEvidence {
  const sanitized = redactStrings(value) as Record<string, unknown>
  for (const key of ownedFields) if (key in value) sanitized[key] = value[key]
  return sanitized as unknown as ConsumerEvidence
}

const candidateInput = option('candidate-tarball', process.env.CANDIDATE_TARBALL)
const configuredCandidateRevision = option('candidate-revision', process.env.CANDIDATE_REVISION)

let evidencePath = process.env.CONSUMER_EVIDENCE_PATH
  ? resolve(process.env.CONSUMER_EVIDENCE_PATH)
  : undefined
let tempRoot: string | undefined
let commands: CommandRecord[] = []
let logs: LogRecord[] = []
let failure: unknown
let releasePostgres: (() => Promise<void>) | undefined
let collectionFailure: AggregateError | undefined

// The first signal stops new commands and lets the run drop its database and stop its cluster; a
// second one exits at once.
const onSignal = (signal: NodeJS.Signals) => {
  if (interruption.signal) process.exit(signal === 'SIGINT' ? 130 : 143)
  interruption.signal = signal
  console.error(`Consumer run interrupted by ${signal}; cleaning up`)
}
process.on('SIGINT', onSignal)
process.on('SIGTERM', onSignal)

const evidence: ConsumerEvidence = {
  revision: 'unavailable',
  sourceChanges: 'unavailable',
  candidateRevision:
    configuredCandidateRevision ?? (candidateInput ? 'unknown external archive revision' : null),
  runtime: process.versions.node,
  packageManager: 'unavailable',
  profile: option('profile', 'all'),
  database: option('database', 'all'),
  userIdType: option('user-id-type', 'integer'),
  usersTable: option('users-table', 'users'),
  prepareOnly: process.argv.includes('--prepare-only'),
  mode: option('mode', 'fresh'),
  commands,
  runs: [],
  status: 'incomplete',
}

try {
  const settings = await import('./helpers/consumer/settings.js')
  settings.validateArguments(process.argv.slice(2))
  const suiteMode = requireSuiteInputs()
  if (suiteMode) assertCandidatePath(settings.candidateInput)
  if (suiteMode) await readSuiteArchives()
  tempRoot = await settings.runRoot()
  evidencePath ??= join(tempRoot, 'evidence.json')
  evidence.profile = settings.profile
  evidence.database = settings.database
  evidence.userIdType = settings.userIdType
  evidence.usersTable = settings.usersTable
  evidence.prepareOnly = settings.prepareOnly
  evidence.mode = settings.mode

  const harness = await import('./helpers/consumer/harness.js')
  commands = harness.commands
  logs = harness.output
  evidence.commands = commands
  evidence.logs = logs

  evidence.revision = harness.run('git', ['rev-parse', 'HEAD'], settings.repoRoot).trim()
  evidence.sourceChanges = harness.run('git', ['status', '--short'], settings.repoRoot).trim()
  evidence.runtime = process.versions.node
  evidence.packageManager = harness.run('pnpm', ['--version'], settings.repoRoot).trim()
  evidence.candidateRevision =
    settings.candidateRevision ??
    (settings.candidateInput ? 'unknown external archive revision' : evidence.revision)

  const createCandidate = async () => {
    if (settings.candidateInput) return resolve(settings.candidateInput)
    harness.run(
      'pnpm',
      ['--config.verify-deps-before-run=false', 'run', 'build'],
      settings.repoRoot
    )
    const packed = join(await settings.runRoot(), 'candidate')
    await mkdir(packed)
    harness.run(
      'pnpm',
      ['--config.verify-deps-before-run=false', 'pack', '--pack-destination', packed],
      settings.repoRoot
    )
    const archives = await readdir(packed).then((files) =>
      files.filter((file) => file.endsWith('.tgz'))
    )
    if (archives.length !== 1)
      throw new Error('Expected one candidate archive, found ' + archives.length)
    return join(packed, archives[0])
  }

  const candidate = await createCandidate()
  const suiteCandidateSha256 = suiteMode ? await verifyCandidate(candidate) : undefined
  evidence.candidateTarball = candidate
  evidence.candidateRevision =
    settings.candidateRevision ??
    (settings.candidateInput ? 'unknown external archive revision' : evidence.revision)
  evidence.candidateSha256 = await harness.digest(candidate)

  const [fresh, minimum, serviceOnly, postgres] = await Promise.all([
    import('./helpers/consumer/fresh.js'),
    import('./helpers/consumer/minimum.js'),
    import('./helpers/consumer/service_only.js'),
    import('./helpers/consumer/postgres.js'),
  ])
  const runCell = (cell: ConsumerCell): Promise<{ appRoot: string }> => {
    const scenario = cell.profile === 'floor' ? 'minimum' : settings.mode
    const runName = `${scenario}-${cell.profile}-${cell.database}`
    if (scenario === 'minimum') return minimum.runMinimumCompatibility(candidate, runName, cell)
    if (scenario === 'service-only') return serviceOnly.runServiceOnly(candidate, runName, cell)
    return fresh.runFresh(candidate, runName, cell)
  }
  // Without CONSUMER_PG_EXTERNAL=1 the harness starts the repository's managed cluster and stops
  // it afterwards unless it was already running. The lock keeps a second managed run from using
  // the cluster this run will stop.
  if (settings.databases.includes('pg') && process.env.CONSUMER_PG_EXTERNAL !== '1') {
    const pnpmRun = (script: string, cleanup = false) =>
      harness.run(
        'pnpm',
        ['--config.verify-deps-before-run=false', 'run', script],
        settings.repoRoot,
        process.env,
        { cleanup }
      )
    await mkdir(dirname(settings.postgresLockPath), { recursive: true })
    const releaseLock = await acquireLock(
      settings.postgresLockPath,
      'another managed PostgreSQL consumer run; wait for it or set CONSUMER_PG_EXTERNAL=1'
    )
    let started = false
    releasePostgres = async () => {
      try {
        if (started) pnpmRun('pg:stop', true)
      } finally {
        await releaseLock()
      }
    }
    started = !pnpmRun('pg:start').includes('already running')
  }
  let exercisedVersion: string | undefined
  for (const profile of settings.profiles) {
    for (const database of settings.databases) {
      await interruptionPoint()
      const run =
        database === 'pg'
          ? await postgres.withRunDatabase(settings.repoRoot, (runDatabase) =>
              runCell({ profile, database, runDatabase })
            )
          : await runCell({ profile, database })
      evidence.runs.push({ profile, database, ...run })
      const installed = JSON.parse(
        await readFile(
          join(run.appRoot, 'node_modules/@kevinjohn/adonisjs-account-kit/package.json'),
          'utf8'
        )
      ) as { name: string; version: string }
      if (installed.name !== '@kevinjohn/adonisjs-account-kit')
        throw new Error(`Unexpected installed candidate: ${installed.name}`)
      exercisedVersion = installed.version
      // A passing app is removed; a failing or prepared one stays for inspection.
      if (!settings.prepareOnly) await rm(run.appRoot, { recursive: true, force: true })
    }
  }

  await interruptionPoint()
  evidence.status = 'passed'
  if (suiteMode && suiteCandidateSha256) {
    if (settings.profiles.length !== 1 || settings.databases.length !== 1)
      throw new Error('Suite evidence requires exactly one profile and database per invocation')
    if (!exercisedVersion) throw new Error('Consumer exercise did not report an installed version')
    await writeSuiteEvidence(
      '@kevinjohn/adonisjs-account-kit',
      exercisedVersion,
      suiteCandidateSha256,
      settings.profiles[0],
      settings.databases[0]
    )
  }
} catch (error) {
  failure = error
  evidence.status = 'failed'
  evidence.error = redact(errorMessage(error))
} finally {
  if (releasePostgres) {
    try {
      await releasePostgres()
    } catch (error) {
      failure =
        failure === undefined
          ? error
          : new AggregateError([failure, error], 'Consumer run and PostgreSQL shutdown failed')
      evidence.status = 'failed'
      evidence.error = redact(errorMessage(failure))
    }
  }
  const collectionErrors: Error[] = []
  if (!evidencePath) {
    try {
      tempRoot ??= await mkdtemp(join(tmpdir(), 'account-kit-consumer-evidence-'))
      evidencePath = join(tempRoot, 'evidence.json')
    } catch (error) {
      collectionErrors.push(error instanceof Error ? error : new Error(String(error)))
    }
  }

  if (evidencePath) {
    try {
      await mkdir(dirname(evidencePath), { recursive: true })
    } catch (error) {
      collectionErrors.push(error instanceof Error ? error : new Error(String(error)))
    }

    if (collectionErrors.length === 0) {
      evidence.commands = commands
      evidence.logs = logs
      try {
        const commandLog = redact(
          logs.map((entry) => '$ ' + entry.command + '\n' + entry.text).join('\n')
        )
        await writeFile(join(dirname(evidencePath), 'commands.log'), commandLog + '\n')
      } catch (error) {
        collectionErrors.push(error instanceof Error ? error : new Error(String(error)))
      }
    }

    if (collectionErrors.length > 0) {
      evidence.status = 'failed'
      evidence.error = [
        evidence.error,
        ...collectionErrors.map(
          (error) => 'Evidence collection failed: ' + redact(errorMessage(error))
        ),
      ]
        .filter(Boolean)
        .join('\n')
    }

    try {
      await writeFile(evidencePath, JSON.stringify(redactedEvidence(evidence), null, 2) + '\n')
    } catch (error) {
      collectionErrors.push(error instanceof Error ? error : new Error(String(error)))
    }
  }

  // A passed run whose evidence is written elsewhere leaves no scratch directory behind.
  if (
    evidence.status === 'passed' &&
    !evidence.prepareOnly &&
    tempRoot &&
    evidencePath &&
    dirname(evidencePath) !== tempRoot
  ) {
    try {
      await rm(tempRoot, { recursive: true, force: true })
      tempRoot = undefined
    } catch (error) {
      collectionErrors.push(error instanceof Error ? error : new Error(String(error)))
    }
  }

  if (collectionErrors.length > 0) {
    const detail = collectionErrors.map((error) => redact(errorMessage(error))).join('\n')
    console.error('Consumer evidence collection failed: ' + detail)
    if (failure) console.error('Consumer scenario also failed: ' + redact(errorMessage(failure)))
    collectionFailure = new AggregateError(
      [...(failure ? [failure] : []), ...collectionErrors],
      'Consumer evidence collection failed'
    )
  }

  if (evidencePath) {
    console.log('Consumer evidence: ' + redact(evidencePath))
    console.log('Consumer run directory: ' + redact(tempRoot ?? dirname(evidencePath)))
    console.log('Candidate revision: ' + redact(evidence.candidateRevision ?? evidence.revision))
    if (evidence.candidateSha256)
      console.log('Candidate SHA-256: ' + redact(evidence.candidateSha256))
    console.log('Status: ' + evidence.status)
  }
}

if (interruption.signal) {
  if (failure) console.error(redact(errorMessage(failure)))
  process.exitCode = interruption.signal === 'SIGINT' ? 130 : 143
} else {
  if (collectionFailure) throw new Error(redact(errorMessage(collectionFailure)))
  if (failure) throw new Error(redact(errorMessage(failure)))
}
