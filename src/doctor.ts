import type { EncryptionService } from '@adonisjs/core/types'
import type { Database } from '@adonisjs/lucid/database'
import { ActionUrls, requireTrustedOrigin } from './action_urls.ts'
import { isClientVerifier } from './client_challenge.ts'
import { requireUserMetadata } from './db.ts'
import { magicLinkVerifierPurpose } from './http/magic_link_session.ts'
import { packageTables } from './package_tables.ts'
import { isSQLiteDialect } from './transaction.ts'
import { userOwnedRows } from './user_rows.ts'
import type { Capability, ResolvedConfig } from './types.ts'

export interface DoctorCheck {
  name: string
  ok: boolean
  detail: string
  fix?: string
}

export interface DoctorInput {
  config: ResolvedConfig | undefined
  db: Database
  limiterBound: boolean
  /** Active default limiter store name, such as `'memory'`, `'database'` or `'redis'`. */
  limiterStore?: string
  appUrl: string | undefined
  environment: 'development' | 'test' | 'production'
  encryption?: Pick<EncryptionService, 'blindIndex'>
  managedSessionMagicLink?: boolean
}

const utcMysqlSessionZones = new Set(['+00:00', 'UTC', 'Z', 'Etc/UTC'])

/** Whether the configuration can create accounts without a local password. */
export function allowsPasswordlessAccountCreation(config: ResolvedConfig): boolean {
  if (config.registration.availability === 'closed') return false
  if (config.enabled.includes('socialAuthentication')) return true
  return (
    config.enabled.includes('registration') &&
    config.enabled.includes('emailVerification') &&
    config.emailVerification.completionMode === 'set-password'
  )
}

// Each proof flow clears the other kind of recovery token, so each needs both tables.
const capabilityTables: Record<Capability, string[]> = {
  passwordReset: [packageTables.passwordResetTokens, packageTables.emailVerificationTokens],
  emailVerification: [packageTables.emailVerificationTokens, packageTables.passwordResetTokens],
  registration: [packageTables.emailVerificationTokens, packageTables.passwordResetTokens],
  emailPasswordManagement: [
    packageTables.emailVerificationTokens,
    packageTables.passwordResetTokens,
  ],
  invitations: [packageTables.accountInvitations],
  dataExport: [
    packageTables.passwordResetTokens,
    packageTables.emailVerificationTokens,
    packageTables.socialIdentities,
    packageTables.accountInvitations,
  ],
  accountDeletion: [],
  socialAuthentication: [
    packageTables.socialIdentities,
    packageTables.socialTransactions,
    packageTables.socialSensitiveProofs,
    packageTables.socialHandoffCodes,
  ],
  magicLinkLogin: [packageTables.loginLinkTokens],
  sessionManagement: [packageTables.accountSessions],
}

const migrationFix =
  'Run `node ace configure @kevinjohn/adonisjs-account-kit`, then `node ace migration:run`'

function checkBackendOrigin(
  name: string,
  value: string | undefined,
  environment: DoctorInput['environment']
): DoctorCheck {
  if (!value)
    return {
      name,
      ok: false,
      detail: 'is not set',
      fix:
        name === 'APP_URL'
          ? 'Pass --app-url with the public base URL'
          : `Set ${name} to the public base URL`,
    }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { name, ok: false, detail: 'is not an absolute URL', fix: 'Use https://example.com' }
  }
  if (!['http:', 'https:'].includes(url.protocol))
    return {
      name,
      ok: false,
      detail: 'must start with http:// or https://',
      fix: 'Use https://example.com',
    }
  if (environment === 'production' && url.protocol !== 'https:')
    return { name, ok: false, detail: 'must use HTTPS in production', fix: 'Use an https:// URL' }
  try {
    requireTrustedOrigin(value, environment)
  } catch (error) {
    return {
      name,
      ok: false,
      detail: (error as Error).message.replace('account_kit: ', ''),
      fix: 'Use an HTTPS base URL without credentials, a query or a fragment; HTTP is allowed only for loopback outside production',
    }
  }
  return { name, ok: true, detail: url.origin }
}

async function checkPackageTables(db: Database, config: ResolvedConfig): Promise<DoctorCheck[]> {
  const required = new Set(config.enabled.flatMap((capability) => capabilityTables[capability]))
  if (config.authentication?.strategy === 'access_tokens')
    required.add(config.authentication.tokenTable)
  if (config.enabled.includes('accountDeletion')) {
    for (const { table } of userOwnedRows) required.add(table)
    required.add(packageTables.accountInvitations)
  }
  if (isSQLiteDialect(db.connection().dialect.name))
    required.add(packageTables.accountTransactionLock)
  // Every credential change clears sign-in links, whether or not magic links are enabled.
  required.add(packageTables.loginLinkTokens)
  // Every credential change clears the sign-in registry, whether or not it is enabled.
  if (config.authentication) required.add(packageTables.accountSessions)
  const missing: string[] = []
  for (const table of required)
    if (!(await db.connection().schema.hasTable(table))) missing.push(table)
  // An installation from before scoped invitations has the table but not the column.
  const invitations = packageTables.accountInvitations
  if (
    required.has(invitations) &&
    !missing.includes(invitations) &&
    !(await db.connection().schema.hasColumn(invitations, 'scope'))
  )
    missing.push(`${invitations}.scope`)
  if (missing.length)
    return [
      {
        name: 'Package tables',
        ok: false,
        detail: `missing ${missing.join(', ')}`,
        fix:
          config.authentication?.strategy === 'access_tokens' &&
          missing.includes(config.authentication.tokenTable)
            ? `${migrationFix}; create the configured access-token table with the application's Auth migration`
            : migrationFix,
      },
    ]
  return [{ name: 'Package tables', ok: true, detail: `${required.size} present` }]
}

async function checkUsersTable(db: Database, config: ResolvedConfig): Promise<DoctorCheck> {
  const name = 'Users table'
  let table: string
  try {
    const metadata = await requireUserMetadata(config)
    table = metadata.table
  } catch (error) {
    return { name, ok: false, detail: (error as Error).message }
  }
  if (!(await db.connection().schema.hasTable(table)))
    return {
      name,
      ok: false,
      detail: `table ${table} does not exist`,
      fix: `Verify the configured users table mapping. Restore ${table} from a backup or run the application's own users migration as appropriate`,
    }
  const columns = ['email', 'password', 'unverified_email', 'email_verified_at']
  if (config.authentication) columns.push('credentials_changed_at')
  const missing: string[] = []
  for (const column of columns)
    if (!(await db.connection().schema.hasColumn(table, column))) missing.push(column)
  if (missing.length)
    return {
      name,
      ok: false,
      detail: `${table} is missing ${missing.join(', ')}`,
      fix: migrationFix,
    }
  if (allowsPasswordlessAccountCreation(config)) {
    const password = await db.connection().columnsInfo(table, 'password')
    if (!password.nullable)
      return {
        name,
        ok: false,
        detail: `${table}.password must allow NULL for passwordless accounts`,
        fix: `Make ${table}.password nullable before allowing passwordless accounts`,
      }
  }
  return { name, ok: true, detail: `${table} has the required columns` }
}

function isUtcMysqlTimeZone(sessionZone: unknown, systemZone: unknown): boolean {
  if (typeof sessionZone !== 'string') return false
  if (utcMysqlSessionZones.has(sessionZone)) return true
  return (
    sessionZone === 'SYSTEM' &&
    typeof systemZone === 'string' &&
    utcMysqlSessionZones.has(systemZone)
  )
}

/**
 * Account Kit writes and compares MySQL timestamps as UTC wall time without an offset, so every
 * MySQL session must run in UTC (`+00:00` or `UTC`) in addition to mysql2's `timezone: 'Z'`.
 */
async function checkMysqlTimeZone(db: Database): Promise<DoctorCheck> {
  const name = 'MySQL time zone'
  const result: unknown = await db
    .connection()
    .rawQuery('select @@session.time_zone as sessionZone, @@system_time_zone as systemZone')
  const rows = Array.isArray(result) ? result[0] : (result as { rows?: unknown[] } | null)?.rows
  const row = Array.isArray(rows)
    ? (rows[0] as { sessionZone?: unknown; systemZone?: unknown } | undefined)
    : undefined
  const sessionZone = typeof row?.sessionZone === 'string' ? row.sessionZone : undefined
  const systemZone = typeof row?.systemZone === 'string' ? row.systemZone : undefined
  if (isUtcMysqlTimeZone(sessionZone, systemZone)) {
    return {
      name,
      ok: true,
      detail: sessionZone === 'SYSTEM' ? `SYSTEM (${systemZone})` : sessionZone!,
    }
  }
  const reported =
    sessionZone === 'SYSTEM' && systemZone ? `SYSTEM (${systemZone})` : (sessionZone ?? 'unknown')
  return {
    name,
    ok: false,
    detail: `session time_zone is ${reported}, expected UTC (+00:00)`,
    fix: "Configure MySQL default-time-zone = '+00:00' or run SET time_zone = '+00:00' in the pool afterCreate hook",
  }
}

function checkMagicLinkEncryption(encryption: DoctorInput['encryption']): DoctorCheck {
  const name = 'Encryption'
  const fix =
    'Configure an AdonisJS encryption driver that supports blindIndex (for example chacha20, aes256gcm, aes256cbc, or aessiv)'
  if (!encryption)
    return {
      name,
      ok: false,
      detail: 'encryption service is not registered for managed session magic links',
      fix,
    }
  try {
    const derived = encryption.blindIndex('account-kit-doctor-probe', magicLinkVerifierPurpose)
    if (!isClientVerifier(derived))
      return {
        name,
        ok: false,
        detail: 'encryption driver blindIndex did not return a valid magic-link verifier',
        fix,
      }
  } catch {
    return {
      name,
      ok: false,
      detail:
        'encryption driver does not support blindIndex required by managed session magic links',
      fix,
    }
  }
  return {
    name,
    ok: true,
    detail: 'encryption driver supports blindIndex for managed session magic links',
  }
}

/** Read-only installation checks; each failure names the step that fixes it. */
export async function runDoctor(input: DoctorInput): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = []
  if (!input.config) {
    checks.push({
      name: 'Config',
      ok: false,
      detail: 'config/account_kit.ts is missing or does not export defineConfig(...)',
      fix: 'Run `node ace configure @kevinjohn/adonisjs-account-kit`',
    })
  } else {
    checks.push({ name: 'Config', ok: true, detail: `enabled: ${input.config.enabled.join(', ')}` })
  }
  if (!input.limiterBound) {
    checks.push({
      name: 'Limiter',
      ok: false,
      detail: '@adonisjs/limiter is not registered',
      fix: 'Run `node ace add @adonisjs/limiter`',
    })
  } else if (input.environment === 'production' && input.limiterStore === 'memory') {
    checks.push({
      name: 'Limiter',
      ok: false,
      detail: 'per-process memory store is not shared across production instances or restarts',
      fix: 'Configure a shared @adonisjs/limiter store such as database or redis in config/limiter.ts',
    })
  } else {
    checks.push({ name: 'Limiter', ok: true, detail: '@adonisjs/limiter is registered' })
  }
  const backendOrigin = input.config && ActionUrls.backendOriginOf(input.config.urls)
  checks.push(
    backendOrigin
      ? checkBackendOrigin(
          backendOrigin.setting ??
            (backendOrigin.value === input.appUrl ? 'APP_URL' : 'urls.backendOrigin'),
          backendOrigin.value,
          input.environment
        )
      : checkBackendOrigin('APP_URL', input.appUrl, input.environment)
  )
  if (input.config) {
    checks.push(...(await checkPackageTables(input.db, input.config)))
    checks.push(await checkUsersTable(input.db, input.config))
    if (input.db.connection().dialect.name === 'mysql')
      checks.push(await checkMysqlTimeZone(input.db))
    if (
      input.config.authentication?.strategy === 'session' &&
      input.config.enabled.includes('magicLinkLogin') &&
      input.managedSessionMagicLink
    )
      checks.push(checkMagicLinkEncryption(input.encryption))
  }
  return checks
}
