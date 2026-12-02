import { randomUUID } from 'node:crypto'
import { sqlTimestamp } from './timestamps.ts'
import { DateTime } from 'luxon'
import { transaction, isUserEmailUniqueViolation } from './db.ts'
import { finishCommitted, createLifecycleEffect, postCommit, settleCommitted } from './effects.ts'
import { normalizeEmail, isEmailShaped } from './email.ts'
import {
  E_ACCOUNT_KIT_AUTHORIZATION,
  E_ACCOUNT_KIT_REGISTRATION_ADMISSION_FAILED,
  E_ACCOUNT_KIT_REGISTRATION_ADMISSION_REQUIRED,
  E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_INVALID_INPUT,
  isCommittedFailure,
} from './errors.ts'
import { isPasswordAllowed } from './password.ts'
import { screenAccountEmail, screenPasswordLocally } from './password_screening.ts'
import { screenBreachedPassword } from './breached_password.ts'
import { buildPasswordAttributes, preparePassword } from './password_hashing.ts'
import { mapRegistrationFields } from './registration_fields.ts'
import { generateToken, hashToken } from './tokens.ts'
import { reopenResendOnFailure } from './token_reuse.ts'
import { expiresAt } from './ttl.ts'
import type { E_ACCOUNT_KIT_POST_COMMIT } from './errors.ts'
import type {
  AccountUser,
  RegistrationAdmission,
  RegistrationInput,
  ResolvedConfig,
} from './types.ts'
import type { ServiceDependencies } from './service_dependencies.ts'

/** Require the configured admission policy before validation or account work. */
export function assertRegistrationAvailable(
  config: Pick<ResolvedConfig, 'registration'>,
  hasAdmission: boolean
): void {
  if (config.registration.availability === 'closed')
    throw new E_ACCOUNT_KIT_AUTHORIZATION('Registration is closed')
  if (config.registration.availability === 'application' && !hasAdmission)
    throw new E_ACCOUNT_KIT_REGISTRATION_ADMISSION_REQUIRED()
}

/**
 * Create an inactive account and its activation proof in one transaction.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function register(
  deps: Pick<ServiceDependencies, 'config' | 'db'>,
  input: RegistrationInput,
  admit?: RegistrationAdmission
): Promise<AccountUser> {
  assertRegistrationAvailable(deps.config, typeof admit === 'function')
  if (!isEmailShaped(input.email)) throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid email')
  const email = normalizeEmail(input.email)
  const allowsPasswordless =
    deps.config.enabled.includes('emailVerification') &&
    deps.config.emailVerification.completionMode === 'set-password'
  const isPasswordless = input.password === undefined && allowsPasswordless
  const newPassword = input.password
  const policy = deps.config.passwordPolicy
  if (!isPasswordless) {
    if (!isPasswordAllowed(newPassword, policy))
      throw new E_ACCOUNT_KIT_INVALID_INPUT('Invalid password')

    screenPasswordLocally(newPassword, policy, input.contextWords, 'password')
    screenAccountEmail(newPassword, email, policy, 'password')
    await screenBreachedPassword(newPassword, policy.breached, 'password')
  }
  const registrationData = await mapRegistrationFields(deps.config, input.registrationData)

  const token = generateToken(deps.config.tokenSecretLength)
  const operationId = randomUUID()
  const password = isPasswordless
    ? null
    : await preparePassword(deps.config.users, newPassword as string)
  let created: AccountUser
  let fault: InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT> | undefined
  try {
    ;({ value: created, fault } = await settleCommitted(
      transaction(deps.db, async (trx) => {
        if (typeof admit === 'function') {
          try {
            await admit({ email }, trx)
          } catch (error) {
            if (!isCommittedFailure(error)) throw error
            throw new E_ACCOUNT_KIT_REGISTRATION_ADMISSION_FAILED({ cause: error })
          }
        }
        if (await deps.config.users.findByEmail(email, trx))
          throw new E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED()
        const user = await deps.config.users.create(
          password === null
            ? {
                email,
                unverifiedEmail: email,
                password: null,
                registrationData,
              }
            : {
                email,
                unverifiedEmail: email,
                ...buildPasswordAttributes(password),
                registrationData,
              },
          trx
        )
        const now = DateTime.utc()
        await trx.table('email_verification_tokens').insert({
          tokenable_id: user.id,
          email,
          current_email: email,
          purpose: 'activation',
          hash: hashToken(token),
          expires_at: sqlTimestamp(trx, expiresAt(now, deps.config.expiresIn.emailVerification)),
          created_at: sqlTimestamp(trx, now),
        })
        return user
      })
    ))
  } catch (error) {
    if (await isUserEmailUniqueViolation(error, deps.config, deps.db))
      throw new E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED()
    throw error
  }

  await finishCommitted(fault, 'Registration committed but follow-ups failed', () =>
    postCommit('Registration follow-up failed', [
      {
        kind: 'delivery',
        run: () =>
          reopenResendOnFailure(deps.db, token, () =>
            deps.config.notify.accountActivationProvision(
              created,
              deps.config.urls.emailVerification(token)
            )
          ),
      },
      createLifecycleEffect(deps.config, {
        type: 'registration.created',
        userId: created.id,
        operationId,
      }),
    ])
  )
  return created
}
