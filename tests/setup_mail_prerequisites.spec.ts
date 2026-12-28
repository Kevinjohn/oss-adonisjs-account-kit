import { readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { planSetup } from './helpers/plan_setup.ts'
import { applySetup } from '../src/setup/apply.ts'
import { withFixture } from './helpers/setup_prerequisites.ts'

test.group('setup mail prerequisites', () => {
  test('unset and indirect Mail selectors remain runtime actions', async ({ assert }) => {
    await withFixture(async (choices, state, root) => {
      choices.mail.integration = 'adonisjs-mail'
      choices.mail.transportEnv = 'MAIL_MAILER'
      state.files['config/mail.ts'] = [
        "import env from '#start/env'",
        "import { defineConfig, transports } from '@adonisjs/mail'",
        "export default defineConfig({ default: env.get('MAIL_MAILER'), mailers: { smtp: transports.smtp({}) } })",
      ].join('\n')
      const missing = await planSetup(choices, state)
      assert.isTrue(
        missing.diagnostics.some(
          ({ field, severity }) => field === 'config/mail.ts' && severity === 'action'
        )
      )
      await writeFile(join(root, '.env'), 'MAIL_MAILER=$APPLICATION_MAILER\n')
      const indirect = await planSetup(choices, state)
      assert.isTrue(
        indirect.diagnostics.some(
          ({ field, severity }) => field === 'mail.transportEnv' && severity === 'action'
        )
      )
      assert.isFalse(
        indirect.diagnostics.some(
          ({ field, severity }) =>
            ['mail.transportEnv', 'config/mail.ts'].includes(field) && severity === 'error'
        )
      )
    })
  })

  test('a blank Mail selector is unresolved, a duplicate one stays blocking', async ({
    assert,
  }) => {
    await withFixture(async (choices, state, root) => {
      choices.mail.integration = 'adonisjs-mail'
      choices.mail.transportEnv = 'MAIL_MAILER'
      state.files['config/mail.ts'] = [
        "import env from '#start/env'",
        "import { defineConfig, transports } from '@adonisjs/mail'",
        "export default defineConfig({ default: env.get('MAIL_MAILER', 'smtp'), mailers: { smtp: transports.smtp({}) } })",
      ].join('\n')
      const selectorDiagnostics = async (line: string) => {
        await writeFile(join(root, '.env'), `ACCOUNT_KIT_MAIL_FROM=person@example.test\n${line}`)
        const plan = await planSetup(choices, state, { env: {} })
        return plan.diagnostics
          .filter(({ field }) => ['mail.transportEnv', 'config/mail.ts'].includes(field))
          .map(({ field, severity, message }) => [field, severity, message])
      }
      const unresolved = [
        'config/mail.ts',
        'action',
        'Confirm the selected Mail mailer and its transport configuration manually before readiness',
      ]
      assert.deepEqual(await selectorDiagnostics('MAIL_MAILER=\n'), [
        ['mail.transportEnv', 'action', 'MAIL_MAILER must be set before readiness can pass'],
        unresolved,
      ])
      assert.deepEqual(await selectorDiagnostics('MAIL_MAILER=smtp\nMAIL_MAILER=ses\n'), [
        ['mail.transportEnv', 'error', 'MAIL_MAILER: Selected environment assignment is ambiguous'],
        [
          'config/mail.ts',
          'error',
          'Resolve runtime Mail and environment module origins before setup',
        ],
      ])
      assert.deepEqual(await selectorDiagnostics('MAIL_MAILER=$APPLICATION_MAILER\n'), [
        [
          'mail.transportEnv',
          'action',
          'MAIL_MAILER refers to other values; verify the selected Mail setting at runtime',
        ],
        unresolved,
      ])
    })
  })

  test('maintained Mail validates brand and sender without leaking values', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      choices.mail.integration = 'adonisjs-mail'
      choices.mail.appName = 'Brand\r\nInjected'
      choices.mail.senderEnv = 'ACCOUNT_KIT_MAIL_FROM'
      state.files['config/mail.ts'] = 'export default defineConfig({ mailers: {} })'
      const prior = process.env.ACCOUNT_KIT_MAIL_FROM
      const unsafeSender = (
        diagnostics: Array<{ field: string; message: string; severity: string }>
      ) =>
        diagnostics.some(
          ({ field, message, severity }) =>
            field === 'mail.senderEnv' &&
            severity === 'error' &&
            message === 'Configured value must be nonblank and safe'
        )
      process.env.ACCOUNT_KIT_MAIL_FROM = 'person@example.test\nInjected'
      try {
        const plan = await planSetup(choices, state, { env: process.env })
        assert.include(
          plan.diagnostics.map(({ field }) => field),
          'mail.appName'
        )
        assert.isTrue(unsafeSender(plan.diagnostics), JSON.stringify(plan.diagnostics))
        assert.isFalse(JSON.stringify(plan.diagnostics).includes('person@example.test'))
        process.env.ACCOUNT_KIT_MAIL_FROM = '   '
        const blank = await planSetup(choices, state, { env: process.env })
        assert.isTrue(unsafeSender(blank.diagnostics), JSON.stringify(blank.diagnostics))
        process.env.ACCOUNT_KIT_MAIL_FROM = 'person@example.test'
        const safe = await planSetup(choices, state, { env: process.env })
        assert.isFalse(unsafeSender(safe.diagnostics), JSON.stringify(safe.diagnostics))
      } finally {
        if (prior === undefined) delete process.env.ACCOUNT_KIT_MAIL_FROM
        else process.env.ACCOUNT_KIT_MAIL_FROM = prior
      }
    })
  })

  test('sender and transport set only in .env count before the app boots', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      choices.mail.integration = 'adonisjs-mail'
      choices.mail.senderEnv = 'ACCOUNT_KIT_MAIL_FROM'
      choices.mail.transportEnv = 'MAIL_MAILER'
      const prior = { from: process.env.ACCOUNT_KIT_MAIL_FROM, mailer: process.env.MAIL_MAILER }
      delete process.env.ACCOUNT_KIT_MAIL_FROM
      delete process.env.MAIL_MAILER
      const readinessActions = (plan: Awaited<ReturnType<typeof planSetup>>) =>
        plan.diagnostics.filter(
          ({ field, message }) =>
            (field === 'mail.senderEnv' || field === 'mail.transportEnv') &&
            message.includes('must be set before readiness')
        )
      try {
        assert.lengthOf(readinessActions(await planSetup(choices, state, { env: process.env })), 2)
        await writeFile(
          join(state.root, '.env'),
          'ACCOUNT_KIT_MAIL_FROM=person@example.test\nMAIL_MAILER=smtp\n'
        )
        assert.lengthOf(readinessActions(await planSetup(choices, state, { env: process.env })), 0)
      } finally {
        await rm(join(state.root, '.env'), { force: true })
        if (prior.from === undefined) delete process.env.ACCOUNT_KIT_MAIL_FROM
        else process.env.ACCOUNT_KIT_MAIL_FROM = prior.from
        if (prior.mailer === undefined) delete process.env.MAIL_MAILER
        else process.env.MAIL_MAILER = prior.mailer
      }
    })
  })

  test('maintained Mail requires a selected mailer and remains unverified statically', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.mail.integration = 'adonisjs-mail'
      choices.mail.transportEnv = 'MAIL_MAILER'
      const previous = process.env.MAIL_MAILER
      process.env.MAIL_MAILER = 'smtp'
      try {
        state.files['config/mail.ts'] =
          "import { defineConfig } from '@adonisjs/mail'\nimport env from '#start/env'\nexport default defineConfig({ default: env.get('MAIL_MAILER'), mailers: {} })"
        const empty = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          empty.diagnostics.some(
            ({ field, severity }) => field === 'config/mail.ts' && severity === 'error'
          )
        )
        state.files['config/mail.ts'] =
          "import { defineConfig } from '@adonisjs/mail'\nimport env from '#start/env'\nexport default defineConfig({ default: env.get('MAIL_MAILER'), mailers: { other: customTransport() } })"
        const wrong = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          wrong.diagnostics.some(
            ({ field, severity }) => field === 'config/mail.ts' && severity === 'error'
          )
        )
        state.files['config/mail.ts'] =
          "import { defineConfig } from '@adonisjs/mail'\nimport env from '#start/env'\nexport default defineConfig({ default: env.get('MAIL_MAILER'), mailers: { smtp: customTransport() } })"
        const selected = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          selected.diagnostics.some(
            ({ field, severity }) => field === 'config/mail.ts' && severity === 'action'
          )
        )
        assert.isFalse(selected.readiness.externalConfigured)
      } finally {
        if (previous === undefined) delete process.env.MAIL_MAILER
        else process.env.MAIL_MAILER = previous
      }
    })
  })

  test('maintained Mail rejects nullish selected values and ambiguous environment imports', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.mail.integration = 'adonisjs-mail'
      choices.mail.transportEnv = 'MAIL_MAILER'
      const previous = process.env.MAIL_MAILER
      process.env.MAIL_MAILER = 'smtp'
      try {
        for (const value of [
          'null',
          'undefined',
          'void 0',
          '(null as unknown)',
          'null!',
          'undefined!',
          'false',
          '42',
          "'smtp'",
          '[]',
          '{}',
          '({} satisfies object)',
          '(/smtp/ as unknown)',
          '<any>null',
          '(<unknown>null)!',
          '<any>(null as unknown)',
          '(<any>undefined)!',
          '<any>false',
          '<any>({})',
        ]) {
          state.files['config/mail.ts'] =
            `import { defineConfig } from '@adonisjs/mail'\nexport default defineConfig({ default: 'smtp', mailers: { smtp: ${value} } })`
          const invalid = await planSetup(choices, state, { env: process.env })
          assert.isTrue(
            invalid.diagnostics.some(
              ({ field, severity, message }) =>
                field === 'config/mail.ts' &&
                severity === 'error' &&
                message.includes('callable transport provider')
            )
          )
          assert.isFalse(invalid.readiness.configurationValid)
        }
        state.files['config/mail.ts'] =
          "import { defineConfig } from '@adonisjs/mail'\nimport env from '#start/env'\nimport * as envModule from '#start/env'\nenvModule.default.get = () => 'other'\nexport default defineConfig({ default: env.get('MAIL_MAILER', 'smtp'), mailers: { smtp: customTransport() } })"
        const ambiguous = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          ambiguous.diagnostics.some(
            ({ field, severity, message }) =>
              field === 'config/mail.ts' && severity === 'error' && message.includes('origins')
          )
        )
        assert.isFalse(ambiguous.readiness.externalConfigured)
        state.files['config/mail.ts'] =
          "import { defineConfig, transports } from '@adonisjs/mail'\nimport env from '#start/env'\nconst other = await import('#start/env')\nother.default.get = () => 'other'\nexport default defineConfig({ default: env.get('MAIL_MAILER', 'smtp'), mailers: { smtp: transports.smtp({}) } })"
        const dynamicEnv = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          dynamicEnv.diagnostics.some(
            ({ field, severity }) => field === 'config/mail.ts' && severity === 'error'
          )
        )
        state.files['config/mail.ts'] =
          "import { defineConfig, transports } from '@adonisjs/mail'\nexport default defineConfig({ default: 'smtp', mailers: { smtp: transports.smtp({}) } })"
        const native = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          native.diagnostics.some(
            ({ field, severity, message }) =>
              field === 'config/mail.ts' &&
              severity === 'action' &&
              message.includes('Verify the selected')
          )
        )
        assert.isFalse(native.readiness.externalConfigured)
        state.files['config/mail.ts'] =
          "import { defineConfig as mailConfig, transports as mailTransport } from '@adonisjs/mail'\nexport default mailConfig({ default: 'smtp', mailers: { smtp: mailTransport.smtp({}) } })"
        const aliasedNative = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          aliasedNative.diagnostics.some(
            ({ field, severity, message }) =>
              field === 'config/mail.ts' &&
              severity === 'action' &&
              message.includes('Verify the selected')
          )
        )
        state.files['config/mail.ts'] =
          "import { defineConfig } from '@adonisjs/mail'\nexport default defineConfig({ default: 'smtp', mailers: { smtp: (<any>(() => ({})))! } })"
        const callable = await planSetup(choices, state, { env: process.env })
        assert.isTrue(
          callable.diagnostics.some(
            ({ field, severity, message }) =>
              field === 'config/mail.ts' &&
              severity === 'action' &&
              message.includes('Verify the selected')
          )
        )
      } finally {
        if (previous === undefined) delete process.env.MAIL_MAILER
        else process.env.MAIL_MAILER = previous
      }
    })
  }).timeout(10_000)

  test('unsafe Mail configuration blocks apply without writing files', async ({ assert }) => {
    await withFixture(async (choices, state, root) => {
      choices.mail.integration = 'adonisjs-mail'
      choices.mail.transportEnv = 'MAIL_MAILER'
      choices.mail.senderEnv = 'ACCOUNT_KIT_MAIL_FROM'
      const previous = process.env.MAIL_MAILER
      const previousSender = process.env.ACCOUNT_KIT_MAIL_FROM
      process.env.MAIL_MAILER = 'smtp'
      process.env.ACCOUNT_KIT_MAIL_FROM = 'person@example.test'
      const cases = [
        "import { defineConfig } from '@adonisjs/mail'\nexport default defineConfig({ default: 'smtp', mailers: { smtp: <any>null } })",
        "import { defineConfig } from '@adonisjs/mail'\nimport env from '#start/env'\nenv.get = () => 'missing'\nexport default defineConfig({ default: env.get('MAIL_MAILER', 'smtp'), mailers: { smtp: () => ({}) } })",
        "import { defineConfig, transports } from '@adonisjs/mail'\ntransports.smtp = () => null\nexport default defineConfig({ default: 'smtp', mailers: { smtp: transports.smtp({}) } })",
        "import { defineConfig, transports } from '@adonisjs/mail'\nconst config = defineConfig({ default: 'smtp', mailers: { smtp: transports.smtp({}) } })\nconfig.mailers.smtp = null\nexport default config",
        "import { defineConfig } from '@adonisjs/mail'\nconst selected = 'smtp'\nexport default defineConfig({ default: selected, mailers: { smtp: () => ({}) } })",
        "import { defineConfig } from '@adonisjs/mail'\nexport default customConfig({ default: 'smtp', mailers: { smtp: () => ({}) } })",
        "import { defineConfig, transports } from '@adonisjs/mail'\nimport env from '#start/env'\nenv.get = () => 'missing'\nexport default defineConfig({ default: 'smtp', mailers: { smtp: transports.smtp({ host: env.get('MAIL_HOST') }) } })",
        "import { defineConfig } from '@adonisjs/mail'\nexport default defineConfig({ default: 'smtp', mailers: { smtp: false ? () => ({}) : () => ({}) } })",
        "import { defineConfig, transports } from '@adonisjs/mail'\nexport default defineConfig({ default: 'smtp', mailers: { smtp: transports.unknown({}) } })",
      ]
      const blocking = (diagnostics: Array<{ field: string; severity: string }>) => [
        ...new Set(
          diagnostics.filter(({ severity }) => severity === 'error').map(({ field }) => field)
        ),
      ]
      try {
        state.files['config/mail.ts'] =
          "import { defineConfig, transports } from '@adonisjs/mail'\nimport env from '#start/env'\nexport default defineConfig({ default: env.get('MAIL_MAILER'), mailers: { smtp: transports.smtp({}) } })"
        const baselinePlan = await planSetup(choices, state, { env: process.env, apply: true })
        const baseline = blocking(baselinePlan.diagnostics)
        assert.notInclude(baseline, 'config/mail.ts')
        for (const mail of cases) {
          state.files['config/mail.ts'] = mail
          const before = await readdir(root)
          const plan = await planSetup(choices, state, { env: process.env, apply: true })
          // The mail configuration adds exactly one blocking field to the fixture's baseline.
          assert.deepEqual(
            blocking(plan.diagnostics).filter((field) => !baseline.includes(field)),
            ['config/mail.ts'],
            mail
          )
          await assert.rejects(() => applySetup(root, plan), /blocking diagnostics/)
          assert.deepEqual(await readdir(root), before)
        }
      } finally {
        if (previous === undefined) delete process.env.MAIL_MAILER
        else process.env.MAIL_MAILER = previous
        if (previousSender === undefined) delete process.env.ACCOUNT_KIT_MAIL_FROM
        else process.env.ACCOUNT_KIT_MAIL_FROM = previousSender
      }
    })
  })

  test('authentication-only service setup leaves email delivery not applicable', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.mode = 'services'
      choices.features = ['authentication']
      choices.managed = []
      choices.policy.registration = 'closed'
      choices.policy.verificationRequired = false
      choices.authentication!.applicationRouteRevocation = true
      delete state.files['config/mail.ts']
      delete state.files['app/services/account_kit_notifications.ts']
      state.installedPackages = state.installedPackages.filter((name) => name !== '@adonisjs/mail')
      delete state.installedVersions['@adonisjs/mail']
      const plan = await planSetup(choices, state)
      const config = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!.content
      assert.equal(plan.pillars.mail, 'not applicable: no email capability selected')
      assert.equal(plan.readiness.delivery, 'not applicable')
      assert.notInclude(config, 'createActionUrls')
      assert.notInclude(config, 'accountKitNotifications')
      assert.notInclude(config, 'createMailNotifications')
      assert.include(config, '  urls: {},')
      assert.include(config, '  notify: {},')
      assert.isFalse(
        plan.diagnostics.some(
          ({ field }) =>
            field.startsWith('mail.') ||
            field === 'config/mail.ts' ||
            field === 'dependencies.@adonisjs/mail'
        )
      )
      assert.notInclude(
        plan.changes.find(({ path }) => path === 'adonisrc.ts')?.content ?? '',
        '@adonisjs/mail/mail_provider'
      )
      assert.notInclude(
        plan.changes.find(({ path }) => path === '.env.account-kit.example')!.content,
        choices.mail.frontendOriginEnv
      )
    })
  })

  test('callback files alone do not certify external configuration', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      const plan = await planSetup(choices, state)
      assert.include(
        plan.diagnostics.map(({ field }) => field),
        'policy.callbacks'
      )
      assert.include(
        plan.diagnostics.map(({ field }) => field),
        'mail.callbacks'
      )
      assert.isFalse(plan.readiness.externalConfigured)
    })
  })
})
