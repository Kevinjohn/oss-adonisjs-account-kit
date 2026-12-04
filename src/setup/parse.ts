import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import {
  emailVerificationCompletionModes,
  registrationAvailabilities,
  setupModes,
  type SetupChoices,
} from './types.ts'
import { DateTime } from 'luxon'
import { expiresAt } from '../ttl.ts'
import { socialProviderNames } from '../social_providers.ts'

/**
 * An unknown field or version: what an older reader sees in a file a newer release wrote. Only the
 * saved and pending choices files say so; a hand-written `--input` file more likely has a typo.
 */
export class UnsupportedSetupChoice extends InvalidArgumentsException {}

export const newerFileHint = 'the file may come from a newer Account Kit; rerun setup'

function record(
  input: unknown,
  path: string,
  keys: readonly string[],
  optional: readonly string[] = []
): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new InvalidArgumentsException(`${path}: expected an object`)
  const value = input as Record<string, unknown>
  for (const key of Object.keys(value)) {
    if (!keys.includes(key) && !optional.includes(key))
      throw new UnsupportedSetupChoice(`${path}.${key}: unsupported field`)
  }
  for (const key of keys) {
    if (!(key in value))
      throw new InvalidArgumentsException(`${path}.${key}: required field is missing`)
  }
  return value
}

function assertString(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string') throw new InvalidArgumentsException(`${path}: expected a string`)
}

function assertBoolean(value: unknown, path: string): asserts value is boolean {
  if (typeof value !== 'boolean') throw new InvalidArgumentsException(`${path}: expected a boolean`)
}

function assertStringArray(value: unknown, path: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    throw new InvalidArgumentsException(`${path}: expected a string array`)
}

/** Fields earlier setup files recorded with their only supported value. */
export const fixedUserFields = {
  connection: 'default',
  primaryKey: 'id',
  emailColumn: 'email',
  passwordColumn: 'password',
  verifiedColumn: 'email_verified_at',
} as const

export type LegacyUserField = keyof typeof fixedUserFields

export type ParsedSetupChoices =
  | { kind: 'valid'; choices: SetupChoices }
  | { kind: 'legacy-user-fields'; choices: SetupChoices; fields: LegacyUserField[] }

/** Separate incompatible historical fields from the choices that can be used or persisted. */
function parseUser(input: unknown) {
  const user = record(
    input,
    'user',
    ['model', 'table', 'idType', 'adapter'],
    Object.keys(fixedUserFields)
  )
  for (const [key, value] of Object.entries(user)) assertString(value, `user.${key}`)
  const fields = (Object.keys(fixedUserFields) as LegacyUserField[]).filter(
    (key) => Object.hasOwn(user, key) && user[key] !== fixedUserFields[key]
  )
  const { model, table, idType, adapter } = user
  return { user: { model, table, idType, adapter } as SetupChoices['user'], fields }
}

function assertAuthenticationChoices(input: unknown): void {
  if (input === null) return
  const auth = record(
    input,
    'authentication',
    ['strategy', 'guard', 'applicationRouteRevocation'],
    ['session', 'token']
  )
  assertString(auth.strategy, 'authentication.strategy')
  if (auth.strategy !== 'session' && auth.strategy !== 'access_tokens')
    throw new InvalidArgumentsException('authentication.strategy: choose session or access_tokens')
  assertString(auth.guard, 'authentication.guard')
  assertBoolean(auth.applicationRouteRevocation, 'authentication.applicationRouteRevocation')
  if (auth.strategy === 'session') {
    if ('token' in auth)
      throw new InvalidArgumentsException('authentication.token: only supported with access_tokens')
    const session = record(auth.session, 'authentication.session', [
      'secureCookie',
      'csrf',
      'originChecked',
      'persistentStore',
    ])
    for (const [key, value] of Object.entries(session))
      assertBoolean(value, `authentication.session.${key}`)
  } else {
    if ('session' in auth)
      throw new InvalidArgumentsException('authentication.session: only supported with session')
    const tokenKeys = ['revocation', 'lifetime', 'abilities']
    const token =
      auth.token === undefined ? {} : record(auth.token, 'authentication.token', [], tokenKeys)
    const missing = tokenKeys.filter((key) => !Object.hasOwn(token, key))
    if (missing.length)
      throw new InvalidArgumentsException(
        `${missing.map((key) => `authentication.token.${key}`).join(', ')}: required fields are missing`
      )
    assertBoolean(token.revocation, 'authentication.token.revocation')
    assertString(token.lifetime, 'authentication.token.lifetime')
    assertStringArray(token.abilities, 'authentication.token.abilities')
    if (token.abilities.some((value) => !value.trim()))
      throw new InvalidArgumentsException(
        'authentication.token.abilities: ability names cannot be blank'
      )
    try {
      expiresAt(DateTime.utc(), token.lifetime)
    } catch {
      throw new InvalidArgumentsException(
        'authentication.token.lifetime: provide a supported positive duration'
      )
    }
  }
}

function assertMailChoices(input: unknown): void {
  const mail = record(input, 'mail', [
    'integration',
    'delivery',
    'senderEnv',
    'transportEnv',
    'appName',
    'backendOriginEnv',
    'frontendOriginEnv',
    'destinations',
    'durableWorkerVerified',
  ])
  for (const key of ['integration', 'delivery', 'appName', 'backendOriginEnv', 'frontendOriginEnv'])
    assertString(mail[key], `mail.${key}`)
  for (const key of ['senderEnv', 'transportEnv']) {
    if (mail[key] !== null) assertString(mail[key], `mail.${key}`)
  }
  assertBoolean(mail.durableWorkerVerified, 'mail.durableWorkerVerified')
  const destinations = mail.destinations
  if (!destinations || typeof destinations !== 'object' || Array.isArray(destinations))
    throw new InvalidArgumentsException('mail.destinations: expected an object')
  for (const [key, value] of Object.entries(destinations)) {
    if (
      !['emailVerification', 'passwordReset', 'invitation', 'emailChange', 'magicLink'].includes(
        key
      )
    )
      throw new UnsupportedSetupChoice(`mail.destinations.${key}: unsupported field`)
    assertString(value, `mail.destinations.${key}`)
  }
}

export function parseRegistrationFields(
  input: unknown
): SetupChoices['policy']['registrationFields'] {
  if (!Array.isArray(input))
    throw new InvalidArgumentsException('policy.registrationFields: expected an array')
  for (const [index, inputField] of input.entries()) {
    const field = record(
      inputField,
      `policy.registrationFields.${index}`,
      ['name', 'type', 'required'],
      ['maxLength']
    )
    assertString(field.name, `policy.registrationFields.${index}.name`)
    assertString(field.type, `policy.registrationFields.${index}.type`)
    assertBoolean(field.required, `policy.registrationFields.${index}.required`)
    if ('maxLength' in field && typeof field.maxLength !== 'number')
      throw new InvalidArgumentsException(
        `policy.registrationFields.${index}.maxLength: expected a number`
      )
  }
  return input as SetupChoices['policy']['registrationFields']
}

function assertPolicyChoices(input: unknown): void {
  const policy = record(
    input,
    'policy',
    [
      'registration',
      'registrationFields',
      'password',
      'verificationRequired',
      'unverifiedActions',
      'invitationPermissionHook',
      'accessRestrictionHook',
    ],
    ['emailVerificationCompletionMode']
  )
  assertString(policy.registration, 'policy.registration')
  if (!(registrationAvailabilities as readonly string[]).includes(policy.registration as string))
    throw new InvalidArgumentsException('policy.registration: choose open, closed or application')
  parseRegistrationFields(policy.registrationFields)
  assertStringArray(policy.unverifiedActions, 'policy.unverifiedActions')
  if (policy.emailVerificationCompletionMode !== undefined) {
    assertString(policy.emailVerificationCompletionMode, 'policy.emailVerificationCompletionMode')
    if (
      !(emailVerificationCompletionModes as readonly string[]).includes(
        policy.emailVerificationCompletionMode as string
      )
    )
      throw new InvalidArgumentsException(
        'policy.emailVerificationCompletionMode: choose set-password or confirm-only'
      )
  }
  for (const key of ['verificationRequired', 'invitationPermissionHook', 'accessRestrictionHook'])
    assertBoolean(policy[key], `policy.${key}`)
  const screeningFlags = ['rejectCommon', 'rejectAccountEmail']
  const password = record(
    policy.password,
    'policy.password',
    ['minLength', 'maxLength', 'letters', 'mixedCase', 'numbers', 'symbols', 'minScore'],
    screeningFlags
  )
  for (const key of ['minLength', 'minScore']) {
    if (typeof password[key] !== 'number')
      throw new InvalidArgumentsException(`policy.password.${key}: expected a number`)
  }
  if (password.maxLength !== null && typeof password.maxLength !== 'number')
    throw new InvalidArgumentsException('policy.password.maxLength: expected a number or null')
  for (const key of ['letters', 'mixedCase', 'numbers', 'symbols'])
    assertBoolean(password[key], `policy.password.${key}`)
  for (const key of screeningFlags)
    if (key in password) assertBoolean(password[key], `policy.password.${key}`)
}

function assertSocialChoices(input: unknown): void {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new InvalidArgumentsException('social: expected an object')
  const status = (input as Record<string, unknown>).status
  if (status === 'enabled') {
    const selected = record(input, 'social', [
      'status',
      'providers',
      'callbackOriginEnv',
      'callbackPath',
      'credentials',
    ])
    assertStringArray(selected.providers, 'social.providers')
    assertString(selected.callbackOriginEnv, 'social.callbackOriginEnv')
    assertString(selected.callbackPath, 'social.callbackPath')
    const credentials = record(selected.credentials, 'social.credentials', [], socialProviderNames)
    for (const [provider, value] of Object.entries(credentials)) {
      const entry = record(value, `social.credentials.${provider}`, [
        'clientIdEnv',
        'clientSecretEnv',
      ])
      assertString(entry.clientIdEnv, `social.credentials.${provider}.clientIdEnv`)
      assertString(entry.clientSecretEnv, `social.credentials.${provider}.clientSecretEnv`)
    }
  } else if (status === 'not-applicable') {
    const skipped = record(input, 'social', ['status', 'reason'])
    assertString(skipped.reason, 'social.reason')
  } else throw new InvalidArgumentsException('social.status: expected enabled or not-applicable')
}

/** Reject unknown fields so a deployment secret cannot be silently written to the setup file. */
export function parseSetupChoices(input: unknown): ParsedSetupChoices {
  const root = record(
    input,
    'setup',
    [
      'version',
      'mode',
      'features',
      'managed',
      'routePrefix',
      'user',
      'authentication',
      'mail',
      'policy',
      'social',
    ],
    ['managedExcept']
  )
  assertStringArray(root.features, 'features')
  assertStringArray(root.managed, 'managed')
  if (root.managedExcept !== undefined) assertStringArray(root.managedExcept, 'managedExcept')
  assertString(root.mode, 'mode')
  if (!(setupModes as readonly string[]).includes(root.mode as string))
    throw new InvalidArgumentsException('mode: choose services or managed')
  if (root.version !== 1) throw new UnsupportedSetupChoice('version: expected 1')
  assertString(root.routePrefix, 'routePrefix')
  const { user, fields } = parseUser(root.user)
  assertAuthenticationChoices(root.authentication)
  assertMailChoices(root.mail)
  assertPolicyChoices(root.policy)
  assertSocialChoices(root.social)
  const choices = { ...root, user } as SetupChoices
  // `set-password` is the runtime default; storing it would stop 0.16.0 reading the file.
  if (choices.policy.emailVerificationCompletionMode === 'set-password') {
    choices.policy = { ...choices.policy }
    delete choices.policy.emailVerificationCompletionMode
  }
  return fields.length
    ? { kind: 'legacy-user-fields', choices, fields }
    : { kind: 'valid', choices }
}

export function requireSetupChoices(input: unknown): SetupChoices {
  const result = parseSetupChoices(input)
  if (result.kind === 'legacy-user-fields')
    throw new InvalidArgumentsException(
      `${result.fields.map((field) => `user.${field}`).join(', ')}: use the supported built-in field values`
    )
  return result.choices
}
