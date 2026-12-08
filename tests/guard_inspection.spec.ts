import { test } from '@japa/runner'
import { inspectGuards } from '../src/setup/guard_inspection.ts'

const authImports = [
  "import { defineConfig } from '@adonisjs/auth'",
  "import { sessionGuard, sessionUserProvider } from '@adonisjs/auth/session'",
  "import { tokensGuard, tokensUserProvider } from '@adonisjs/auth/access_tokens'",
  "import { accountKitSessionGuard } from '@kevinjohn/adonisjs-account-kit/auth'",
]
const userProvider = 'sessionUserProvider({ model: () => import("#models/user") })'

function authConfig(...lines: string[]) {
  return [...authImports, ...lines].join('\n')
}

test.group('inspectGuards', () => {
  test('a direct accountKitSessionGuard is a session guard with its model', async ({ assert }) => {
    const state = await inspectGuards(
      authConfig(
        `export default defineConfig({ guards: { web: accountKitSessionGuard({ provider: ${userProvider} }) } })`
      )
    )
    assert.deepEqual(state, {
      strategies: { web: 'session' },
      models: { web: '#models/user' },
      tokenProviders: {},
      importedProviders: [],
    })
  })

  test('a guard and its provider may be top-level consts in the same file', async ({ assert }) => {
    const state = await inspectGuards(
      authConfig(
        `const userProvider = ${userProvider}`,
        'const webGuard = accountKitSessionGuard({ provider: userProvider })',
        'const authConfig = defineConfig({ guards: { web: webGuard } })',
        'export default authConfig'
      )
    )
    assert.deepEqual(state.strategies, { web: 'session' })
    assert.deepEqual(state.models, { web: '#models/user' })
    assert.deepEqual(state.importedProviders, [])
  })

  test('an imported provider is listed instead of guessed', async ({ assert }) => {
    const state = await inspectGuards(
      authConfig(
        "import { userProvider, accessTokenUserProvider } from '#services/masquerade_user_provider'",
        "import { effectiveSessionGuard } from '@kevinjohn/adonisjs-masquerade/auth'",
        'const webGuard = accountKitSessionGuard({ provider: userProvider })',
        'const apiGuard = tokensGuard({ provider: accessTokenUserProvider })',
        'export default defineConfig({ guards: {',
        '  web: webGuard,',
        '  web_effective: effectiveSessionGuard(webGuard),',
        '  api: apiGuard,',
        '} })'
      )
    )
    assert.deepEqual(state, {
      strategies: { web: 'session', api: 'access_tokens' },
      models: {},
      tokenProviders: {},
      importedProviders: ['web', 'api'],
    })
  })

  test('stock sessionGuard and tokensGuard keep their models and token provider', async ({
    assert,
  }) => {
    const state = await inspectGuards(
      authConfig(
        'export default defineConfig({ guards: {',
        `  web: sessionGuard({ useRememberMeTokens: false, provider: ${userProvider} }),`,
        '  api: tokensGuard({ provider: tokensUserProvider({ tokens: "accessTokens", model: () => import("#models/user") }) }),',
        '} })'
      )
    )
    assert.deepEqual(state, {
      strategies: { web: 'session', api: 'access_tokens' },
      models: { web: '#models/user', api: '#models/user' },
      tokenProviders: { api: 'accessTokens' },
      importedProviders: [],
    })
  })

  test('a let binding and a type-only import are not followed', async ({ assert }) => {
    const reassignable = await inspectGuards(
      authConfig(
        `const userProvider = ${userProvider}`,
        'let webGuard = accountKitSessionGuard({ provider: userProvider })',
        'export default defineConfig({ guards: { web: webGuard } })'
      )
    )
    assert.deepEqual(reassignable.strategies, {})
    const typeOnly = await inspectGuards(
      authConfig(
        "import type { userProvider } from '#services/masquerade_user_provider'",
        'export default defineConfig({ guards: { web: accountKitSessionGuard({ provider: userProvider }) } })'
      )
    )
    assert.deepEqual(typeOnly.importedProviders, [])
    assert.deepEqual(typeOnly.models, {})
  })

  test('shorthand guards and providers are read', async ({ assert }) => {
    const local = await inspectGuards(
      authConfig(
        `const provider = ${userProvider}`,
        'const web = accountKitSessionGuard({ provider })',
        'export default defineConfig({ guards: { web } })'
      )
    )
    assert.deepEqual(local, {
      strategies: { web: 'session' },
      models: { web: '#models/user' },
      tokenProviders: {},
      importedProviders: [],
    })
    const imported = await inspectGuards(
      authConfig(
        "import { provider } from '#services/masquerade_user_provider'",
        'const web = accountKitSessionGuard({ provider })',
        'export default defineConfig({ guards: { web } })'
      )
    )
    assert.deepEqual(imported, {
      strategies: { web: 'session' },
      models: {},
      tokenProviders: {},
      importedProviders: ['web'],
    })
  })

  test('a spread, a repeated name or a shorthand default is not read', async ({ assert }) => {
    const guard = `accountKitSessionGuard({ provider: ${userProvider} })`
    for (const guards of [
      `{ ...others, web: ${guard} }`,
      `{ web: ${guard}, web: ${guard} }`,
      `{ web = ${guard} }`,
    ]) {
      const state = await inspectGuards(
        authConfig(
          'const others = {}',
          `const web = ${guard}`,
          `export default defineConfig({ guards: ${guards} })`
        )
      )
      assert.deepEqual(state.strategies, {}, guards)
    }
  })
})
