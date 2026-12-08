import { test } from '@japa/runner'
import { addAuthenticationDiagnostics } from '../src/setup/validate_authentication.ts'
import type { SetupDiagnostic } from '../src/setup/types.ts'
import { withFixture } from './helpers/setup_prerequisites.ts'

const session = { secureCookie: true, csrf: true, originChecked: true, persistentStore: true }
const token = { revocation: true, lifetime: '30 days', abilities: [] }

function guardDiagnostics(diagnostics: SetupDiagnostic[]) {
  return diagnostics
    .filter(({ field }) => field === 'authentication.guard')
    .map(({ message, severity }) => ({ message, severity }))
}

test.group('addAuthenticationDiagnostics', () => {
  test('an imported session provider asks for manual model verification', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      choices.authentication = {
        strategy: 'session',
        guard: 'web',
        session,
        applicationRouteRevocation: true,
      }
      state.guardModels = {}
      state.guardImportedProviders = ['web']
      const diagnostics: SetupDiagnostic[] = []
      addAuthenticationDiagnostics(diagnostics, choices, state, false)
      assert.deepEqual(guardDiagnostics(diagnostics), [
        {
          message: 'Selected guard imports its user provider; verify it loads #models/user',
          severity: 'action',
        },
      ])
    })
  })

  test('an imported token provider is not reported as a missing accessTokens provider', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.authentication = {
        strategy: 'access_tokens',
        guard: 'api',
        token,
        applicationRouteRevocation: true,
      }
      state.guards = ['api']
      state.guardStrategies = { api: 'access_tokens' }
      state.guardModels = {}
      state.guardImportedProviders = ['api']
      const diagnostics: SetupDiagnostic[] = []
      addAuthenticationDiagnostics(diagnostics, choices, state, false)
      assert.deepEqual(guardDiagnostics(diagnostics), [
        {
          message:
            'Selected guard imports its user provider; verify it loads #models/user with the model accessTokens provider',
          severity: 'action',
        },
      ])
    })
  })

  test('an inline model that differs and a strategy that differs stay blocking', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.authentication = {
        strategy: 'session',
        guard: 'web',
        session,
        applicationRouteRevocation: true,
      }
      state.guardModels = { web: '#models/admin' }
      const mismatch: SetupDiagnostic[] = []
      addAuthenticationDiagnostics(mismatch, choices, state, false)
      assert.deepEqual(guardDiagnostics(mismatch), [
        {
          message:
            'Selected guard must load the selected user model through its conventional user provider',
          severity: 'error',
        },
      ])
      state.guardStrategies = { web: 'access_tokens' }
      state.guardImportedProviders = ['web']
      const strategy: SetupDiagnostic[] = []
      addAuthenticationDiagnostics(strategy, choices, state, false)
      assert.deepEqual(guardDiagnostics(strategy), [
        {
          message:
            'Selected guard must use the matching sessionGuard, accountKitSessionGuard or tokensGuard driver',
          severity: 'error',
        },
      ])
    })
  })
})
