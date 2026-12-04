import { accessTokenOwner } from './access_token_owner.ts'
import { RuntimeException } from '@adonisjs/core/exceptions'
// The account export: one versioned JSON document of the data Account Kit holds for a user.
import { DateTime } from 'luxon'
import { confirmActor } from './actor_confirmation.ts'
import { matchEmailVerificationProof } from './email_verification_proof.ts'
import { revision } from './credential_revision.ts'
import { transaction } from './db.ts'
import { settleCommitted } from './effects.ts'
import { E_ACCOUNT_KIT_POST_COMMIT } from './errors.ts'
import type {
  AccountDataInput,
  AccountExport,
  AccountUser,
  ResolvedAuthenticationConfig,
  Trx,
  UserId,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'
import { readIsoTimestamp, sqlTimestamp } from './timestamps.ts'
import { decodeScopeColumn } from './invitation_scope.ts'
import { packageTables } from './package_tables.ts'
import { readSessionExpiry } from './session_expiry.ts'
import { isSessionTrackingEnabled } from './session_tracking.ts'

/** Round-trip through JSON so the document holds exactly what a download would contain. */
function copyApplicationExportSection(value: unknown): unknown {
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch (cause) {
    throw new RuntimeException(
      'account_kit: exportAccountData must return JSON-serialisable data',
      { cause }
    )
  }
  if (text === undefined)
    throw new RuntimeException('account_kit: exportAccountData must return JSON-serialisable data')
  return JSON.parse(text)
}

async function readPendingAccountOperations(
  trx: Trx,
  user: AccountUser,
  now: string
): Promise<AccountExport['pending']> {
  const reset = await trx
    .from(packageTables.passwordResetTokens)
    .where('tokenable_id', user.id)
    .where('email', user.email)
    .where('expires_at', '>', now)
    .first()
  const verification = await trx
    .from(packageTables.emailVerificationTokens)
    .select('purpose', 'email', 'current_email')
    .where('tokenable_id', user.id)
    .where('expires_at', '>', now)
    .first()
  const currentProof = verification && matchEmailVerificationProof(verification, user)
  return {
    passwordReset: Boolean(reset),
    emailVerification: currentProof?.purpose === 'activation',
    emailChange: currentProof?.purpose === 'email_change' ? currentProof.email : null,
  }
}

async function listExportedAccessTokens(
  trx: Trx,
  auth: ResolvedAuthenticationConfig,
  userId: UserId
) {
  const rows = await trx
    .from(auth.tokenTable)
    .select('id', 'name', 'created_at', 'last_used_at', 'expires_at')
    .where(accessTokenOwner(auth, userId))
    .orderBy('id')
  return rows.map((row) => ({
    id: row.id,
    name: row.name ?? null,
    createdAt: readIsoTimestamp(row.created_at),
    lastUsedAt: readIsoTimestamp(row.last_used_at),
    expiresAt: readIsoTimestamp(row.expires_at),
  }))
}

async function listExportedSessions(trx: Trx, userId: UserId, absoluteExpiry?: string | number) {
  const rows = await trx
    .from(packageTables.accountSessions)
    .select('id', 'label', 'created_at', 'last_seen_at', 'expires_at')
    .where('user_id', userId)
    .orderBy('id')
  return rows.map((row) => ({
    id: row.id,
    label: row.label ?? null,
    createdAt: readIsoTimestamp(row.created_at)!,
    lastSeenAt: readIsoTimestamp(row.last_seen_at)!,
    expiresAt: readSessionExpiry(row, absoluteExpiry),
  }))
}

/**
 * Build the account export document. It reads only what the current configuration exposes:
 * rows kept from a previous authentication strategy or a disabled capability (access tokens after
 * a switch to sessions, signed-in devices without `sessionManagement`) are deleted with the account
 * but not exported. Deleting old access tokens needs an `authentication` config that still names
 * their table and type.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function exportAccountData(
  deps: ServiceDependencies,
  input: AccountDataInput
): Promise<AccountExport> {
  const { config } = deps
  await deps.throttler.consume('identity:user', String(input.actorId), config.throttle)
  const { value: document, fault } = await settleCommitted(
    transaction(deps.db, async (trx): Promise<AccountExport> => {
      const user = await confirmActor(config, trx, {
        actorId: input.actorId,
        currentPassword: input.currentPassword,
        recentProof: input.recentProof,
        purpose: 'account_export',
      })
      const generatedAt = DateTime.utc()
      const now = sqlTimestamp(trx, generatedAt)
      const identities = await trx
        .from(packageTables.socialIdentities)
        .where('user_id', user.id)
        .orderBy('id')
      const invitations = await trx
        .from(packageTables.accountInvitations)
        .select('email', 'role', 'scope', 'created_at', 'expires_at')
        .where('inviter_id', user.id)
        .where('expires_at', '>', now)
        .orderBy('id')
      return {
        format: 'adonisjs-account-kit/export',
        version: 1,
        generatedAt: generatedAt.toISO(),
        account: {
          id: user.id,
          email: user.email,
          unverifiedEmail: user.unverifiedEmail,
          emailVerifiedAt: user.emailVerifiedAt?.toUTC().toISO() ?? null,
          hasPassword: user.hasPassword,
          // The column is required only when login is configured.
          credentialsChangedAt: config.authentication ? await revision(trx, config, user.id) : null,
        },
        socialIdentities: identities.map((row) => ({
          provider: row.provider,
          providerUserId: row.provider_user_id,
          email: row.email,
          emailVerified: Boolean(row.email_verified),
          name: row.name,
          nickname: row.nickname,
          avatarUrl: row.avatar_url,
          confirmedAt: readIsoTimestamp(row.confirmed_at),
          createdAt: readIsoTimestamp(row.created_at)!,
        })),
        invitationsSent: invitations.map((row) => ({
          email: row.email,
          role: row.role,
          scope: decodeScopeColumn(row.scope),
          createdAt: readIsoTimestamp(row.created_at)!,
          expiresAt: readIsoTimestamp(row.expires_at)!,
        })),
        ...(config.authentication?.strategy === 'access_tokens'
          ? { accessTokens: await listExportedAccessTokens(trx, config.authentication, user.id) }
          : {}),
        ...(isSessionTrackingEnabled(config)
          ? {
              sessions: await listExportedSessions(
                trx,
                user.id,
                config.sessionManagement.absoluteExpiry
              ),
            }
          : {}),
        pending: await readPendingAccountOperations(trx, user, now),
        application: config.exportAccountData
          ? copyApplicationExportSection(await config.exportAccountData(user, trx))
          : null,
      }
    })
  )
  if (fault)
    throw new E_ACCOUNT_KIT_POST_COMMIT(fault.message, {
      cause: fault.cause,
      outcome: { kind: 'account_export', document },
    })
  return document
}
