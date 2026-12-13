// Command-line options and paths shared by every packed-consumer scenario.
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UserIdType } from '../../../configure.ts'

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
export const fixtureRoot = join(repoRoot, 'examples/api')
const nodeMajor = Number(process.versions.node.split('.')[0])

if (nodeMajor !== 24) {
  throw new Error(`Node 24 is required; current runtime is ${process.versions.node}`)
}

function option(name: string, fallback: string): string
function option(name: string, fallback?: string): string | undefined
function option(name: string, fallback?: string) {
  const prefix = `--${name}=`
  const arg = process.argv.find((value) => value.startsWith(prefix))
  return arg ? arg.slice(prefix.length) : fallback
}

const valueOptions = new Set([
  'mode',
  'profile',
  'database',
  'user-id-type',
  'users-table',
  'candidate-tarball',
  'candidate-revision',
])

/**
 * Rejects unknown, malformed and repeated options before the harness runs anything. The options
 * above read the first match only, so a typo or a second value would otherwise change the run
 * silently. A standalone `--` (from `pnpm test:consumer -- ...`) is allowed.
 */
export function validateArguments(args: string[]) {
  const seen = new Set<string>()
  for (const arg of args) {
    if (arg === '--') continue
    const match = /^--([a-z-]+)(=?)/.exec(arg)
    const name = match?.[1] ?? ''
    const known = match?.[2] === '=' ? valueOptions.has(name) : arg === '--prepare-only'
    if (!known) throw new Error(`Unknown or malformed argument: ${arg}. ${usage}`)
    if (seen.has(name)) throw new Error(`Repeated argument: --${name}`)
    seen.add(name)
  }
}

export type Profile = 'floor' | 'latest'
export type Database = 'sqlite' | 'pg'
/** One profile and database pair; a PostgreSQL cell runs in its own database. */
export interface ConsumerCell {
  profile: Profile
  database: Database
  runDatabase?: string
}

export const usage = 'Use --profile=floor|latest|all --database=sqlite|pg|all'
export const mode = option('mode', 'fresh')
export const profile = option('profile', 'all')
export const database = option('database', 'all')
export const userIdType = option('user-id-type', 'integer') as UserIdType
export const usersTable = option('users-table', 'users')
export const prepareOnly = process.argv.includes('--prepare-only')
export const candidateInput = option(
  'candidate-tarball',
  process.env.SUITE_CANDIDATE_TARBALL ?? process.env.CANDIDATE_TARBALL
)
export const candidateRevision = option('candidate-revision', process.env.CANDIDATE_REVISION)

if (!['floor', 'latest', 'all'].includes(profile) || !['sqlite', 'pg', 'all'].includes(database))
  throw new Error(usage)
if (!['fresh', 'service-only'].includes(mode)) throw new Error(`Unknown mode: ${mode}`)
// The floor profile runs the exact-floor compatibility fixture; the other scenarios need latest.
if (mode === 'service-only' && profile !== 'latest') {
  throw new Error('--mode=service-only requires --profile=latest')
}
// A prepared app is kept for inspection; a PostgreSQL run database is always dropped afterwards.
if (prepareOnly && (mode !== 'fresh' || profile !== 'latest' || database !== 'sqlite')) {
  throw new Error('--prepare-only supports --profile=latest --database=sqlite in fresh mode only')
}
if (!['integer', 'string', 'uuid'].includes(userIdType)) {
  throw new Error(`Unknown user ID type: ${userIdType}`)
}
if (!/^[a-z][a-z0-9_]*$/.test(usersTable))
  throw new Error(`Invalid users table name: ${usersTable}`)
if (
  (mode !== 'fresh' || profile !== 'latest') &&
  (userIdType !== 'integer' || usersTable !== 'users')
) {
  throw new Error('Other users tables and ID types require --profile=latest in fresh mode')
}

export const profiles: Profile[] = profile === 'all' ? ['floor', 'latest'] : [profile as Profile]
export const databases: Database[] = database === 'all' ? ['sqlite', 'pg'] : [database as Database]

let runDirectory: Promise<string> | undefined

/** The run's scratch directory, created on first use so importing these settings writes nothing. */
export function runRoot(): Promise<string> {
  runDirectory ??= mkdtemp(join(tmpdir(), 'account-kit-consumer-'))
  return runDirectory
}

export const secret = process.env.DB_PASSWORD ?? ''

/** The lock a managed PostgreSQL run holds; `CONSUMER_PG_LOCK` moves it, as the tests do. */
export const postgresLockPath =
  process.env.CONSUMER_PG_LOCK || join(repoRoot, 'tmp', 'consumer-pg.lock')

/**
 * The PostgreSQL server a run uses. With `CONSUMER_PG_EXTERNAL=1` it comes from `DB_*`; otherwise
 * it is the managed `pg.sh` cluster on loopback, whatever other `DB_*` values are exported. Only
 * `DB_PORT` applies to both, because `pg.sh` starts the cluster on it.
 */
export function postgresSettings() {
  const env = process.env
  const port = env.DB_PORT ?? '55432'
  if (env.CONSUMER_PG_EXTERNAL !== '1') {
    return { host: '127.0.0.1', port, user: 'account_kit', password: '', database: 'package_test' }
  }
  return {
    host: env.DB_HOST ?? '127.0.0.1',
    port,
    user: env.DB_USER ?? 'account_kit',
    password: env.DB_PASSWORD ?? '',
    database: env.DB_DATABASE ?? 'package_test',
  }
}
