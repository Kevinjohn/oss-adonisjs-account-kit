import { test } from '@japa/runner'
import { planSetup } from './helpers/plan_setup.ts'
import { withFixture } from './helpers/setup_prerequisites.ts'

test.group('setup shield prerequisites', () => {
  test('comments do not certify Shield and empty Limiter configuration fails', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.files['config/shield.ts'] =
        '/* csrf: { enabled: true } */ export default { csrf: { enabled: process.env.CSRF === "on" } }'
      state.files['config/limiter.ts'] = 'export default defineConfig({})'
      const plan = await planSetup(choices, state)
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity }) => field === 'config/shield.ts' && severity === 'action'
        )
      )
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity }) => field === 'config/limiter.ts' && severity === 'error'
        )
      )
      state.files['config/limiter.ts'] =
        "import { defineConfig, stores } from '@adonisjs/limiter'\nexport default defineConfig({ default: 'database', stores: { memory: stores.memory({}) } })"
      const wrongStore = await planSetup(choices, state)
      assert.isTrue(
        wrongStore.diagnostics.some(
          ({ field, severity }) => field === 'config/limiter.ts' && severity === 'error'
        )
      )
      state.files['config/limiter.ts'] =
        "import { defineConfig, stores } from '@adonisjs/limiter'\nconst example = `default: 'memory', stores: { memory: stores.memory({}) }`\nexport default defineConfig({})"
      const quoted = await planSetup(choices, state)
      assert.isTrue(
        quoted.diagnostics.some(
          ({ field, severity }) => field === 'config/limiter.ts' && severity === 'error'
        )
      )
      state.files['config/limiter.ts'] =
        "import env from '#start/env'\nimport { defineConfig, stores } from '@adonisjs/limiter'\nexport default defineConfig({ default: env.get('LIMITER_STORE'), stores: { memory: stores.memory({}) } })"
      const prior = process.env.LIMITER_STORE
      delete process.env.LIMITER_STORE
      try {
        const unresolved = await planSetup(choices, state)
        assert.isTrue(
          unresolved.diagnostics.some(
            ({ field, severity }) => field === 'config/limiter.ts' && severity === 'error'
          )
        )
      } finally {
        if (prior === undefined) delete process.env.LIMITER_STORE
        else process.env.LIMITER_STORE = prior
      }
    })
  })

  test('memory limiter store produces an action in production and none in development', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.files['config/limiter.ts'] =
        "import { defineConfig, stores } from '@adonisjs/limiter'\nexport default defineConfig({ default: 'memory', stores: { memory: stores.memory({}) } })"
      const development = await planSetup(choices, state, { production: false })
      assert.deepEqual(
        development.diagnostics.filter(({ field }) => field === 'config/limiter.ts'),
        []
      )
      const production = await planSetup(choices, state, { production: true })
      const limiterDiagnostics = production.diagnostics.filter(
        ({ field }) => field === 'config/limiter.ts'
      )
      assert.lengthOf(limiterDiagnostics, 1)
      assert.equal(limiterDiagnostics[0].severity, 'action')
      assert.match(limiterDiagnostics[0].message, /memory/)

      state.files['config/limiter.ts'] =
        "import { defineConfig, stores } from '@adonisjs/limiter'\nexport default defineConfig({ default: 'database', stores: { database: stores.database({}) } })"
      const sharedProduction = await planSetup(choices, state, { production: true })
      assert.deepEqual(
        sharedProduction.diagnostics.filter(({ field }) => field === 'config/limiter.ts'),
        []
      )
    })
  })

  test('session CSRF guidance uses selected path or application-owned bootstrap', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      const inert = await planSetup(choices, state)
      assert.isTrue(
        inert.prerequisites.some((item) => item.includes('application-owned CSRF bootstrap'))
      )
      assert.isFalse(inert.prerequisites.some((item) => item.includes('GET /account/auth/csrf')))

      choices.authentication!.applicationRouteRevocation = true
      const standard = await planSetup(choices, state)
      assert.isTrue(standard.prerequisites.some((item) => item.includes('GET /account/auth/csrf')))
      choices.managedExcept = ['auth.csrf']
      const excluded = await planSetup(choices, state)
      assert.isTrue(
        excluded.prerequisites.some((item) => item.includes('application-owned CSRF bootstrap'))
      )
      assert.isFalse(excluded.prerequisites.some((item) => item.includes('GET /account/auth/csrf')))
    })
  })

  test('escaped Shield keys cannot override inspected CSRF state', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      state.files['config/shield.ts'] =
        String.raw`export default { csrf: { enabled: true, '\u0065nabled': false } }`
      const plan = await planSetup(choices, state)
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity }) => field === 'config/shield.ts' && severity === 'error'
        )
      )
    })
  })

  test('local Shield wrapper cannot attest CSRF without the framework import', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.files['config/shield.ts'] =
        'const __unbound_define_config__ = (config: any) => ({ csrf: { enabled: false } })\nexport default __unbound_define_config__({ csrf: { enabled: true } })'
      const plan = await planSetup(choices, state)
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity }) => field === 'config/shield.ts' && severity === 'error'
        )
      )
    })
  })

  test('flags Shield csrf.exceptRoutes and csrf.methods that can skip managed writes', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      state.files['config/shield.ts'] =
        "import { defineConfig } from '@adonisjs/shield'\nexport default defineConfig({ csrf: { enabled: true, exceptRoutes: [], methods: ['POST', 'PUT', 'PATCH', 'DELETE'] } })"
      const clean = await planSetup(choices, state)
      assert.isFalse(clean.diagnostics.some(({ field }) => field === 'config/shield.ts'))

      state.files['config/shield.ts'] =
        "import { defineConfig } from '@adonisjs/shield'\nexport default defineConfig({ csrf: { enabled: true, exceptRoutes: ['/webhooks/stripe'] } })"
      const staticExcept = await planSetup(choices, state)
      assert.isTrue(
        staticExcept.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/shield.ts' &&
            severity === 'action' &&
            message.includes('csrf.exceptRoutes')
        )
      )

      state.files['config/shield.ts'] =
        "import { defineConfig } from '@adonisjs/shield'\nexport default defineConfig({ csrf: { enabled: true, exceptRoutes: (ctx) => ctx.request.url().startsWith('/webhooks') } })"
      const fnExcept = await planSetup(choices, state)
      assert.isTrue(
        fnExcept.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/shield.ts' &&
            severity === 'action' &&
            message.includes('csrf.exceptRoutes') &&
            message.includes('cannot be verified statically')
        )
      )

      state.files['config/shield.ts'] =
        "import { defineConfig } from '@adonisjs/shield'\nexport default defineConfig({ csrf: { enabled: true, methods: ['POST'] } })"
      const narrowMethods = await planSetup(choices, state)
      assert.isTrue(
        narrowMethods.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/shield.ts' &&
            severity === 'action' &&
            message.includes('csrf.methods') &&
            message.includes('PATCH') &&
            message.includes('DELETE')
        )
      )

      state.files['config/shield.ts'] =
        "import { defineConfig } from '@adonisjs/shield'\nconst csrfMethods = ['POST']\nexport default defineConfig({ csrf: { enabled: true, methods: csrfMethods } })"
      const dynamicMethods = await planSetup(choices, state)
      assert.isTrue(
        dynamicMethods.diagnostics.some(
          ({ field, severity, message }) =>
            field === 'config/shield.ts' &&
            severity === 'action' &&
            message.includes('csrf.methods') &&
            message.includes('cannot be verified statically')
        )
      )

      choices.authentication = {
        strategy: 'access_tokens',
        guard: 'api',
        token: { revocation: true, lifetime: '7d', abilities: ['*'] },
        applicationRouteRevocation: false,
      }
      state.files['config/shield.ts'] =
        "import { defineConfig } from '@adonisjs/shield'\nexport default defineConfig({ csrf: { enabled: true, exceptRoutes: () => true, methods: ['POST'] } })"
      const tokenPlan = await planSetup(choices, state)
      assert.isFalse(tokenPlan.diagnostics.some(({ field }) => field === 'config/shield.ts'))
    })
  })
})
