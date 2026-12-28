import fs from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join, sep } from 'node:path'
import { test } from '@japa/runner'
import { inspectSetup } from '../src/setup/inspect.ts'
import { planSetup } from './helpers/plan_setup.ts'
import { applySetup } from '../src/setup/apply.ts'
import { requireSetupChoices } from '../src/setup/parse.ts'
import { fixture, registerSetupTeardown } from './helpers/setup_project_fixture.ts'
import { withFixture } from './helpers/setup_prerequisites.ts'

/** Makes every migration template unreadable until the test's cleanup runs. */
function failTemplateReads(cleanup: (handler: () => void) => void) {
  const access = fs.promises.access
  fs.promises.access = async (path, mode) => {
    if (String(path).includes(`${sep}make${sep}migration${sep}`) && String(path).endsWith('.stub'))
      throw Object.assign(new Error('EIO: template'), { code: 'EIO' })
    return access(path, mode)
  }
  syncBuiltinESMExports()
  cleanup(() => {
    fs.promises.access = access
    syncBuiltinESMExports()
  })
}

test.group('setup choice validation', (group) => {
  registerSetupTeardown(group)

  test('choices the generators cannot render are reported, not thrown', async ({ assert }) => {
    const { root, choices } = await fixture()
    choices.user.table = 'app-users'
    const table = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    assert.include(
      table.diagnostics.map(({ field }) => field),
      'user.table'
    )

    const { choices: social } = await fixture()
    social.features = ['authentication', 'registration', 'socialAuthentication']
    social.managed = ['socialAuthentication']
    social.policy.registration = 'open'
    social.social = {
      status: 'enabled',
      providers: ['github'],
      callbackOriginEnv: 'ACCOUNT_KIT_SOCIAL_ORIGIN',
      callbackPath: '/account/auth/oauth/{provider}/callback',
      credentials: {},
    }
    const missing = await planSetup(social, await inspectSetup(root), { timestamp: 1234 })
    assert.isTrue(missing.diagnostics.some(({ severity }) => severity === 'error'))
    assert.isUndefined(missing.changes.find(({ path }) => path === 'config/ally.ts'))
  })

  test('an unknown feature name is reported as a features diagnostic', async ({ assert }) => {
    const { root, choices } = await fixture()
    choices.features = [...choices.features, 'typo' as never]
    const plan = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    assert.include(
      plan.diagnostics.map(({ field }) => field),
      'features'
    )
  })

  test('application registration excludes generated managed signup by default', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.features.push('registration', 'emailVerification')
    choices.managed.push('registration')
    choices.mail.destinations.emailVerification = 'account/verify'
    choices.policy.registration = 'application'
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(plan.diagnostics.some(({ field }) => field === 'policy.registration'))
    assert.notInclude(plan.endpoints, 'auth.signup')
    assert.notInclude(
      plan.endpointLocations.map(({ name }) => name),
      'auth.signup'
    )
    assert.include(
      plan.changes.find(({ path }) => path === 'start/account_kit_routes.ts')?.content,
      'except: ["auth.signup"]'
    )
  })

  test('unresolved database selection blocks apply before any write', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nconst other = await import('#start/env')\nother.default.get = () => 'mysql'\nexport default defineConfig({ connection: env.get('DB_CONNECTION', 'sqlite'), connections: { sqlite: { client: 'better-sqlite3' }, mysql: { client: 'mysql2' } } })"
    )
    const state = await inspectSetup(root)
    assert.equal(state.database, 'unknown')
    const before = await readdir(root)
    const plan = await planSetup(choices, state, { apply: true, timestamp: 1234 })
    assert.isTrue(
      plan.diagnostics.some(
        ({ field, severity }) => field === 'database.client' && severity === 'error'
      )
    )
    await assert.rejects(() => applySetup(root, plan), /blocking diagnostics/)
    assert.deepEqual(await readdir(root), before)
  })

  test('a migration template read failure is thrown with an unresolved database', async ({
    assert,
    cleanup,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, 'config/database.ts'),
      "import { defineConfig } from '@adonisjs/lucid'\nimport env from '#start/env'\nconst other = await import('#start/env')\nother.default.get = () => 'mysql'\nexport default defineConfig({ connection: env.get('DB_CONNECTION', 'sqlite'), connections: { sqlite: { client: 'better-sqlite3' }, mysql: { client: 'mysql2' } } })"
    )
    const state = await inspectSetup(root)
    assert.equal(state.database, 'unknown')
    failTemplateReads(cleanup)
    await assert.rejects(() => planSetup(choices, state, { timestamp: 1234 }), /EIO: template/)
  })

  test('an invalid users table leaves migrations out but still throws a read failure', async ({
    assert,
    cleanup,
  }) => {
    const { root, choices } = await fixture()
    choices.user.table = 'app-users'
    const state = await inspectSetup(root)
    const plan = await planSetup(choices, state, { timestamp: 1234 })
    assert.include(
      plan.diagnostics.map(({ field }) => field),
      'user.table'
    )
    assert.isFalse(plan.changes.some(({ path }) => path.startsWith('database/migrations/')))
    failTemplateReads(cleanup)
    await assert.rejects(() => planSetup(choices, state, { timestamp: 1234 }), /EIO: template/)
  })

  test('blocks unsupported guard, topology, password bounds and login retirement', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.managed.push('authentication')
    choices.features.push('authentication')
    choices.authentication = {
      strategy: 'session',
      guard: 'missing',
      session: { secureCookie: false, csrf: false, originChecked: false, persistentStore: false },
      applicationRouteRevocation: false,
    }
    choices.policy.password.minLength = 257
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.includeMembers(
      plan.diagnostics.map(({ field }) => field),
      ['authentication.guard', 'authentication.applicationRouteRevocation', 'policy.password']
    )
    await assert.rejects(() => applySetup(root, plan), /Setup has blocking diagnostics/)
    await writeFile(join(root, 'config/account_kit_setup.json'), `${JSON.stringify(choices)}\n`)
    choices.features = ['passwordReset']
    choices.managed = []
    choices.authentication = null
    const retirement = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.include(
      retirement.diagnostics.map(({ field }) => field),
      'authentication.retirement'
    )
  })

  test('rejects insecure production origins without disclosing their values', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const previousApp = process.env.APP_URL
    const previousFrontend = process.env.ACCOUNT_KIT_FRONTEND_URL
    process.env.APP_URL = 'http://account.example.test/root/'
    process.env.ACCOUNT_KIT_FRONTEND_URL = 'http://account.example.test/'
    try {
      const plan = await planSetup(choices, await inspectSetup(root, { env: process.env }), {
        env: process.env,
        production: true,
      })
      assert.includeMembers(
        plan.diagnostics.map(({ field }) => field),
        ['mail.backendOriginEnv', 'mail.frontendOriginEnv']
      )
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'mail.frontendOriginEnv' && severity === 'error' && /HTTPS/i.test(message)
        )
      )
      assert.notInclude(JSON.stringify(plan.diagnostics), 'account.example.test')
      assert.isFalse(plan.readiness.productionReady)
    } finally {
      if (previousApp === undefined) delete process.env.APP_URL
      else process.env.APP_URL = previousApp
      if (previousFrontend === undefined) delete process.env.ACCOUNT_KIT_FRONTEND_URL
      else process.env.ACCOUNT_KIT_FRONTEND_URL = previousFrontend
    }
  })

  test('resolves selected mail origins from the application environment file', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, '.env'),
      'APP_URL=https://accounts.example.test\nACCOUNT_KIT_FRONTEND_URL=https://app.example.test\n'
    )
    const plan = await planSetup(choices, await inspectSetup(root), {
      production: true,
      env: {},
    })
    assert.notInclude(
      plan.diagnostics
        .filter(({ field }) => field.startsWith('mail.'))
        .map(({ message }) => message),
      'APP_URL must be set before readiness can pass'
    )
    assert.notInclude(
      plan.diagnostics.map(({ field }) => field),
      'mail.backendOriginEnv'
    )
    assert.notInclude(
      plan.diagnostics.map(({ field }) => field),
      'mail.frontendOriginEnv'
    )
  })

  test('resolves named alternate mail origins and preserves explicit override precedence', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.mail.backendOriginEnv = 'ACCOUNT_BACKEND_ORIGIN'
    await writeFile(
      join(root, '.env'),
      'ACCOUNT_BACKEND_ORIGIN=http://file.example.test\nACCOUNT_KIT_FRONTEND_URL=https://app.example.test\n'
    )
    const plan = await planSetup(choices, await inspectSetup(root), {
      production: true,
      env: { ACCOUNT_BACKEND_ORIGIN: 'https://process.example.test' },
    })
    assert.notInclude(
      plan.diagnostics.map(({ field }) => field),
      'mail.backendOriginEnv'
    )
  })

  test('rejects insecure production origins found only in an environment file', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, '.env'),
      'APP_URL=http://accounts.example.test\nACCOUNT_KIT_FRONTEND_URL=https://app.example.test\n'
    )
    const plan = await planSetup(choices, await inspectSetup(root), {
      production: true,
      env: {},
    })
    assert.isTrue(
      plan.diagnostics.some(
        ({ field, severity, message }) =>
          field === 'mail.backendOriginEnv' && severity === 'error' && /HTTPS/i.test(message)
      )
    )
    assert.notInclude(JSON.stringify(plan.diagnostics), 'accounts.example.test')
  })

  test('reports an absent selected origin as an action diagnostic', async ({ assert }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), { env: {} })
    assert.isTrue(
      plan.diagnostics.some(
        ({ field, severity, message }) =>
          field === 'mail.backendOriginEnv' &&
          severity === 'action' &&
          /APP_URL must be set/.test(message)
      )
    )
  })

  test('explains when a selected origin cannot be inspected safely', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, '.env'),
      'APP_URL=https://first.example.test\nAPP_URL=https://second.example.test\n'
    )
    const plan = await planSetup(choices, await inspectSetup(root), { env: {} })
    const diagnostic = plan.diagnostics.find(({ field }) => field === 'mail.backendOriginEnv')
    assert.isDefined(diagnostic)
    assert.match(diagnostic!.message, /could not be inspected safely.*ambiguous/i)
    assert.notMatch(diagnostic!.message, /first\.example\.test|second\.example\.test/)
  })

  test('reports an interpolated selected origin as an action, not an error', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, '.env'),
      'HOST=localhost\nPORT=3333\nAPP_URL=http://${HOST}:${PORT}\nACCOUNT_KIT_FRONTEND_URL=https://app.example.test\n'
    )
    for (const production of [false, true]) {
      const plan = await planSetup(choices, await inspectSetup(root), { production, env: {} })
      const diagnostic = plan.diagnostics.find(({ field }) => field === 'mail.backendOriginEnv')
      assert.equal(diagnostic?.severity, 'action')
      assert.match(diagnostic!.message, /APP_URL refers to other values/)
    }
  })

  test('resolves selected social callback origins from an environment file', async ({ assert }) => {
    const { root, choices } = await fixture()
    choices.features.push('socialAuthentication', 'registration', 'emailVerification')
    choices.policy.registration = 'open'
    choices.social = {
      status: 'enabled',
      providers: ['google'],
      callbackOriginEnv: 'SOCIAL_CALLBACK_ORIGIN',
      callbackPath: '/account-kit/auth/oauth/{provider}/callback',
      credentials: {
        google: { clientIdEnv: 'GOOGLE_CLIENT_ID', clientSecretEnv: 'GOOGLE_CLIENT_SECRET' },
      },
    }
    await writeFile(
      join(root, '.env'),
      'APP_URL=https://accounts.example.test\nACCOUNT_KIT_FRONTEND_URL=https://app.example.test\nSOCIAL_CALLBACK_ORIGIN=https://social.example.test\n'
    )
    const plan = await planSetup(choices, await inspectSetup(root), { env: {} })
    assert.notInclude(
      plan.diagnostics.map(({ field }) => field),
      'social.callbackOriginEnv'
    )
  })

  test('reports ambiguous and indirect social credential assignments', async ({ assert }) => {
    const { root, choices } = await fixture()
    choices.features.push('socialAuthentication', 'registration', 'emailVerification')
    choices.policy.registration = 'open'
    choices.social = {
      status: 'enabled',
      providers: ['google'],
      callbackOriginEnv: 'APP_URL',
      callbackPath: '/account-kit/auth/oauth/{provider}/callback',
      credentials: {
        google: { clientIdEnv: 'GOOGLE_CLIENT_ID', clientSecretEnv: 'GOOGLE_CLIENT_SECRET' },
      },
    }
    await writeFile(
      join(root, '.env'),
      'APP_URL=https://accounts.example.test\nACCOUNT_KIT_FRONTEND_URL=https://app.example.test\nGOOGLE_CLIENT_ID=${SHARED_ID}\nGOOGLE_CLIENT_SECRET=first-private-secret\nGOOGLE_CLIENT_SECRET=second-private-secret\n'
    )
    const plan = await planSetup(choices, await inspectSetup(root), { env: {} })
    const secret = plan.diagnostics.find(
      ({ field }) => field === 'social.credentials.google.clientSecretEnv'
    )
    assert.equal(secret?.severity, 'error')
    assert.match(secret!.message, /^GOOGLE_CLIENT_SECRET: .*ambiguous/i)
    const id = plan.diagnostics.find(
      ({ field }) => field === 'social.credentials.google.clientIdEnv'
    )
    assert.equal(id?.severity, 'action')
    assert.match(id!.message, /GOOGLE_CLIENT_ID refers to other values/)
    assert.notMatch(JSON.stringify(plan.diagnostics), /private-secret|SHARED_ID/)
  })

  test('stops on an existing managed prefix and rejects hidden JSON fields', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(
      join(root, 'start/routes.ts'),
      "import router from '@adonisjs/core/services/router'\nrouter.post('/account/auth/password-reset', handler)\n"
    )
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.include(
      plan.diagnostics.map(({ field }) => field),
      'routePrefix'
    )
    await assert.rejects(() => applySetup(root, plan), /blocking diagnostics/)
    assert.throws(
      () => requireSetupChoices({ ...choices, privateApiKey: 'must-never-persist' }),
      /privateApiKey: unsupported field/
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
  })

  test('additional registration fields are explicit and protected properties are refused', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.features.push('registration')
    choices.policy.registration = 'open'
    choices.policy.registrationFields = [
      { name: 'fullName', type: 'string', required: true, maxLength: 120 },
    ]
    const plan = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content
    assert.include(config, 'mapFields: mapRegistrationFields')
    assert.include(config, 'mapRegistrationData: (data, user)')
    assert.include(config, 'registrationData.${key} is not allowed')
    assert.include(
      config,
      "import { E_ACCOUNT_KIT_INVALID_INPUT } from '@kevinjohn/adonisjs-account-kit/errors'"
    )
    assert.include(
      config,
      'throw new E_ACCOUNT_KIT_INVALID_INPUT(`account_kit: registrationData.${field.name} is required`)'
    )
    choices.policy.registrationFields.push({ name: 'Role', type: 'string', required: true })
    const blocked = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.include(
      blocked.diagnostics.map(({ field }) => field),
      'policy.registrationFields.1.name'
    )
    await assert.rejects(() => applySetup(root, blocked), /blocking diagnostics/)
  })

  test('refuses a registration field named credentials_changed_at', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      choices.policy.registration = 'application'
      choices.managedExcept = ['auth.signup']
      choices.policy.registrationFields = [
        { name: 'credentials_changed_at', type: 'string', required: false },
      ]
      const plan = await planSetup(choices, state)
      assert.include(
        plan.diagnostics.map(({ field }) => field),
        'policy.registrationFields.0.name'
      )
    })
  })

  test('saved choices with the fixed user fields at their supported values still parse', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const saved = {
        ...choices,
        user: {
          ...choices.user,
          connection: 'default',
          primaryKey: 'id',
          emailColumn: 'email',
          passwordColumn: 'password',
          verifiedColumn: 'email_verified_at',
        },
      }
      assert.deepEqual(requireSetupChoices(saved), choices)
      const plan = await planSetup(saved, state)
      assert.notIncludeMembers(
        plan.diagnostics.map(({ field }) => field),
        ['user', 'user.connection']
      )
      const written = plan.changes.find(({ path }) => path === 'config/account_kit_setup.json')
      assert.deepEqual(JSON.parse(written!.content).user, choices.user)
    })
  })

  test('a saved fixed user field with another value is still reported', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      const plan = await planSetup(
        { ...choices, user: { ...choices.user, emailColumn: 'mail' } },
        state
      )
      assert.include(
        plan.diagnostics.map(({ field }) => field),
        'user'
      )
      assert.deepEqual(plan.choices.user, choices.user)
      const saved = plan.changes.find(({ path }) => path === 'config/account_kit_setup.json')
      assert.deepEqual(JSON.parse(saved!.content).user, choices.user)
    })
  })

  test('runtime feature dependency does not depend on verification policy', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      choices.features = ['authentication', 'emailPasswordManagement']
      choices.managed = ['authentication', 'emailPasswordManagement']
      choices.policy.registration = 'closed'
      choices.policy.verificationRequired = false
      const plan = await planSetup(choices, state)
      assert.include(
        plan.diagnostics.map(({ field }) => field),
        'features'
      )
    })
  })

  test('excluded managed signup permits application admission and rejects prototype field names', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.policy.registration = 'application'
      choices.managedExcept = ['auth.signup']
      choices.policy.registrationFields = [{ name: '__proto__', type: 'string', required: false }]
      const plan = await planSetup(choices, state)
      assert.isFalse(plan.diagnostics.some(({ field }) => field === 'policy.registration'))
      assert.include(
        plan.diagnostics.map(({ field }) => field),
        'policy.registrationFields.0.name'
      )
    })
  })

  test('registration requires verification service even with application-owned endpoints', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.features = ['registration']
      choices.managed = []
      const plan = await planSetup(choices, state)
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'features' &&
            severity === 'error' &&
            message.includes('Registration requires')
        )
      )
    })
  })

  test('authentication retirement identifies application-owned access middleware cleanup', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.existingChoices = structuredClone(choices)
      state.files['app/middleware/account_kit_access_middleware.ts'] =
        'export default class AccountAccess {}'
      choices.authentication = null
      choices.managed = []
      const plan = await planSetup(choices, state)
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'authentication.retirement' &&
            severity === 'action' &&
            message.includes('application-owned routes')
        )
      )
    })
  })

  test('an unavailable inventory never reports a stale retirement impact', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, 'config/account_kit_setup.json'), JSON.stringify(choices))
    const plan = await planSetup(choices, await inspectSetup(root), {
      retirementImpact: {
        inspectedAccounts: 3,
        affectedAccounts: 0,
        checkedAt: '2026-11-04T00:00:00.000Z',
      },
      runtimeInventoryUnavailable: true,
    })
    assert.isNull(plan.retirementImpact)
    assert.deepEqual(
      plan.diagnostics.filter(({ severity }) => severity === 'error').map(({ field }) => field),
      ['authentication.retirement']
    )
  })

  test('confirm-only verification completion mode requires emailVerification feature', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.features = ['authentication']
      choices.managed = []
      choices.policy.registration = 'closed'
      choices.policy.verificationRequired = false
      choices.policy.unverifiedActions = []
      choices.policy.emailVerificationCompletionMode = 'confirm-only'
      const plan = await planSetup(choices, state)
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity }) =>
            field === 'policy.emailVerificationCompletionMode' && severity === 'error'
        )
      )

      choices.policy.emailVerificationCompletionMode = 'set-password'
      const defaultModePlan = await planSetup(choices, state)
      assert.isFalse(
        defaultModePlan.diagnostics.some(
          ({ field }) => field === 'policy.emailVerificationCompletionMode'
        )
      )
    })
  })
  test('confirm-only verification with reachable registration advises passwordReset', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.features = ['authentication', 'registration', 'emailVerification']
      choices.managed = []
      choices.policy.registration = 'open'
      choices.policy.emailVerificationCompletionMode = 'confirm-only'
      const advice = async () => {
        const { diagnostics } = await planSetup(choices, state)
        return diagnostics.filter(({ message }) =>
          message.startsWith('Confirm-only verification keeps the password set at signup')
        )
      }
      const [diagnostic, ...rest] = await advice()
      assert.deepEqual(rest, [])
      assert.equal(diagnostic?.field, 'features')
      assert.equal(diagnostic?.severity, 'action')

      choices.policy.registration = 'application'
      assert.lengthOf(await advice(), 1)

      choices.policy.registration = 'closed'
      assert.deepEqual(await advice(), [])

      choices.policy.registration = 'open'
      choices.features.push('passwordReset')
      assert.deepEqual(await advice(), [])

      choices.features.pop()
      choices.policy.emailVerificationCompletionMode = 'set-password'
      assert.deepEqual(await advice(), [])
    })
  })

  test('accepts any valid unverifiedActions subset when verification is required and rejects unsupported entries', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.policy.verificationRequired = true
      choices.policy.unverifiedActions = ['logout']
      const plan = await planSetup(choices, state)
      assert.isFalse(plan.diagnostics.some(({ field }) => field === 'policy.unverifiedActions'))
      const written = plan.changes.find(({ path }) => path === 'config/account_kit_setup.json')
      assert.deepEqual(JSON.parse(written!.content).policy.unverifiedActions, [
        'logout',
        'verificationResend',
        'passwordReset',
      ])

      choices.policy.unverifiedActions = ['unknownAction' as never]
      const invalid = await planSetup(choices, state)
      assert.isTrue(
        invalid.diagnostics.some(
          ({ field, message }) =>
            field === 'policy.unverifiedActions' && message === 'Unsupported limited action'
        )
      )
    })
  })
})
