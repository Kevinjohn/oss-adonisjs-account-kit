import { test } from '@japa/runner'
import { buildDefaultSetupChoices } from '../src/setup/defaults.ts'
import { serializeSetupChoices } from '../src/setup/changes.ts'
import { requireSetupChoices } from '../src/setup/parse.ts'
import type { SetupChoices } from '../src/setup/types.ts'

test.group('setup choice parsing', () => {
  test('standard defaults require explicit invitation and social opt-in', ({ assert }) => {
    const choices = buildDefaultSetupChoices()
    assert.notInclude(choices.features, 'invitations')
    assert.notInclude(choices.managed, 'invitations')
    assert.equal(choices.social.status, 'not-applicable')
    assert.equal(choices.mail.integration, 'adonisjs-mail')
  })

  test('defaults enable offline screening and old setup choices remain valid', ({ assert }) => {
    const choices = buildDefaultSetupChoices()
    assert.isTrue(choices.policy.password.rejectCommon)
    assert.isTrue(choices.policy.password.rejectAccountEmail)

    choices.policy.password.rejectCommon = false
    choices.policy.password.rejectAccountEmail = false
    assert.deepEqual(requireSetupChoices(choices), choices)

    delete choices.policy.password.rejectCommon
    delete choices.policy.password.rejectAccountEmail
    assert.deepEqual(requireSetupChoices(choices), choices)
  })

  test('semantic setup choices reject invalid registration, duration and abilities', ({
    assert,
  }) => {
    const choices = buildDefaultSetupChoices()
    choices.policy.registration = 'typo' as never
    assert.throws(() => requireSetupChoices(choices), /policy.registration/)
    choices.policy.registration = 'open'
    choices.authentication = {
      strategy: 'access_tokens',
      guard: 'api',
      token: { revocation: true, lifetime: 'nonsense', abilities: ['*'] },
      applicationRouteRevocation: true,
    }
    assert.throws(() => requireSetupChoices(choices), /authentication.token.lifetime/)
    choices.authentication.token!.lifetime = '7d'
    choices.authentication.token!.abilities = ['']
    assert.throws(() => requireSetupChoices(choices), /authentication.token.abilities/)
  })

  test('rejects an invalid mode and an unsupported version', ({ assert }) => {
    const choices = buildDefaultSetupChoices()
    assert.throws(
      () => requireSetupChoices({ ...choices, mode: 'typo' }),
      'mode: choose services or managed'
    )
    assert.throws(() => requireSetupChoices({ ...choices, version: 2 }), 'version: expected 1')
  })

  test('rejects the other strategy’s payload even when the selected payload is complete', ({
    assert,
  }) => {
    const choices = buildDefaultSetupChoices()
    const token = { revocation: true, lifetime: '7d', abilities: ['*'] }
    const authentication = { ...choices.authentication!, token }
    assert.throws(
      () => requireSetupChoices({ ...choices, authentication }),
      /authentication.token: only supported with access_tokens/
    )
    assert.throws(
      () =>
        requireSetupChoices({
          ...choices,
          authentication: { ...authentication, strategy: 'access_tokens' },
        }),
      /authentication.session: only supported with session/
    )
  })

  test('the authentication type accepts only the payload for its strategy', ({ expectTypeOf }) => {
    type Auth = NonNullable<SetupChoices['authentication']>
    type Session = Extract<Auth, { strategy: 'session' }>
    type Tokens = Extract<Auth, { strategy: 'access_tokens' }>
    expectTypeOf<Omit<Session, 'token'> & Pick<Tokens, 'token'>>().not.toExtend<Auth>()
    expectTypeOf<Omit<Tokens, 'session'> & Pick<Session, 'session'>>().not.toExtend<Auth>()
    expectTypeOf<Omit<Tokens, 'token'>>().not.toExtend<Auth>()
  })

  test('reports all missing token fields for absent and partial token payloads', ({ assert }) => {
    const choices = buildDefaultSetupChoices()
    const auth = { strategy: 'access_tokens', guard: 'api', applicationRouteRevocation: true }
    assert.throws(
      () => requireSetupChoices({ ...choices, authentication: auth }),
      /authentication.token.revocation, authentication.token.lifetime, authentication.token.abilities/
    )
    assert.throws(
      () =>
        requireSetupChoices({ ...choices, authentication: { ...auth, token: { lifetime: '7d' } } }),
      /authentication.token.revocation, authentication.token.abilities/
    )
  })

  test('rejects an unknown authentication strategy and non-boolean password rules', ({
    assert,
  }) => {
    const choices = buildDefaultSetupChoices()
    assert.throws(
      () =>
        requireSetupChoices({
          ...choices,
          authentication: { ...choices.authentication, strategy: 'jwt' },
        }),
      'authentication.strategy: choose session or access_tokens'
    )
    for (const key of [
      'letters',
      'mixedCase',
      'numbers',
      'symbols',
      'rejectCommon',
      'rejectAccountEmail',
    ] as const) {
      const policy = buildDefaultSetupChoices()
      policy.policy.password[key] = 'yes' as never
      assert.throws(() => requireSetupChoices(policy), `policy.password.${key}: expected a boolean`)
    }
  })

  test('saved choices omit the default completion mode so 0.16.0 can read them', ({ assert }) => {
    // The policy keys the 0.16.0 reader accepts; it rejects any other field.
    const policyKeysIn0160 = [
      'registration',
      'registrationFields',
      'password',
      'verificationRequired',
      'unverifiedActions',
      'invitationPermissionHook',
      'accessRestrictionHook',
    ]
    const choices = buildDefaultSetupChoices()
    const written = (value: SetupChoices) =>
      JSON.parse(serializeSetupChoices(value)) as SetupChoices
    assert.sameMembers(Object.keys(written(choices).policy), policyKeysIn0160)
    choices.policy.emailVerificationCompletionMode = 'set-password'
    assert.sameMembers(Object.keys(written(choices).policy), policyKeysIn0160)
    assert.notProperty(requireSetupChoices(choices).policy, 'emailVerificationCompletionMode')
    assert.equal(choices.policy.emailVerificationCompletionMode, 'set-password')

    choices.policy.emailVerificationCompletionMode = 'confirm-only'
    assert.equal(written(choices).policy.emailVerificationCompletionMode, 'confirm-only')
    assert.deepEqual(requireSetupChoices(choices), choices)

    delete choices.policy.emailVerificationCompletionMode
    assert.deepEqual(requireSetupChoices(choices), choices)
    assert.throws(() => requireSetupChoices({ ...choices, version: 2 }), 'version: expected 1')
    assert.throws(
      () => requireSetupChoices({ ...choices, policy: { ...choices.policy, futureField: true } }),
      'policy.futureField: unsupported field'
    )
    // A hand-written `--input` file with a typo is not told it may come from a newer release.
    assert.throws(
      () => requireSetupChoices({ ...choices, policy: { ...choices.policy, registraton: 'open' } }),
      /^policy\.registraton: unsupported field$/
    )

    const invalidMode = buildDefaultSetupChoices()
    invalidMode.policy.emailVerificationCompletionMode = 'instant' as never
    assert.throws(
      () => requireSetupChoices(invalidMode),
      'policy.emailVerificationCompletionMode: choose set-password or confirm-only'
    )

    const nullMode = buildDefaultSetupChoices()
    nullMode.policy.emailVerificationCompletionMode = null as never
    assert.throws(
      () => requireSetupChoices(nullMode),
      'policy.emailVerificationCompletionMode: expected a string'
    )
  })

  test('parses any valid unverifiedActions subset and always serializes the full list', ({
    assert,
  }) => {
    for (const subset of [[], ['logout'], ['logout', 'passwordReset']] as const) {
      const choices = buildDefaultSetupChoices()
      choices.policy.unverifiedActions = [...subset]
      assert.deepEqual(requireSetupChoices(choices), choices)
      const serialized = JSON.parse(serializeSetupChoices(choices)) as SetupChoices
      assert.deepEqual(serialized.policy.unverifiedActions, [
        'logout',
        'verificationResend',
        'passwordReset',
      ])
    }
  })
})
