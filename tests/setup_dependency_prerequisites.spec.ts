import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import { planSetup } from './helpers/plan_setup.ts'
import { supportedDependencyRanges } from '../src/setup/plan_dependencies.ts'
import { withFixture } from './helpers/setup_prerequisites.ts'

test.group('setup dependency prerequisites', () => {
  test('setup requires an explicitly installed supported TypeScript parser', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      delete state.installedVersions.typescript
      state.installedPackages = state.installedPackages.filter((name) => name !== 'typescript')
      const missing = await planSetup(choices, state)
      assert.deepEqual(
        missing.diagnostics
          .filter(({ field }) => field === 'dependencies.typescript')
          .map(({ severity, message }) => [severity, message]),
        [['error', 'Install typescript explicitly before applying']]
      )
      state.installedPackages.push('typescript')
      state.installedVersions.typescript = '5.8.0'
      const old = await planSetup(choices, state)
      assert.isTrue(
        old.diagnostics.some(
          ({ field, severity }) => field === 'dependencies.typescript' && severity === 'error'
        )
      )
      state.installedVersions.typescript = '6.0.3'
      const supported = await planSetup(choices, state)
      assert.isFalse(
        supported.diagnostics.some(
          ({ field, severity }) => field === 'dependencies.typescript' && severity === 'error'
        )
      )
    })
  })

  test('service-only proposal does not register Vine or require its package', async ({
    assert,
  }) => {
    await withFixture(async (choices, state) => {
      choices.mode = 'services'
      choices.managed = []
      choices.features = ['passwordReset']
      choices.authentication = null
      choices.policy.accessRestrictionHook = false
      state.installedPackages = state.installedPackages.filter((name) => name !== '@vinejs/vine')
      delete state.installedVersions['@vinejs/vine']
      const plan = await planSetup(choices, state)
      assert.notInclude(
        plan.diagnostics.map(({ field }) => field),
        'dependencies.@vinejs/vine'
      )
      assert.notInclude(
        plan.changes.find(({ path }) => path === 'adonisrc.ts')?.content ?? '',
        'vinejs_provider'
      )
    })
  })

  test('checks selected package minima and maintained destination rules', async ({ assert }) => {
    await withFixture(async (choices, state) => {
      state.installedVersions['@adonisjs/lucid'] = '22.0.0'
      state.installedVersions['@vinejs/vine'] = '4.0.0'
      state.installedVersions['@adonisjs/mail'] = '9.0.0'
      choices.mail.destinations.passwordReset = '%2e%2e/reset'
      choices.mail.destinations.emailVerification = ' account/verify '
      const plan = await planSetup(choices, state)
      const fields = plan.diagnostics.map(({ field }) => field)
      assert.include(fields, 'dependencies.@adonisjs/lucid')
      assert.include(fields, 'dependencies.@vinejs/vine')
      assert.notInclude(fields, 'dependencies.@adonisjs/mail')
      assert.include(fields, 'mail.destinations.passwordReset')
      assert.include(fields, 'mail.destinations.emailVerification')
    })
  })

  test('matches every setup dependency floor to the published peer dependency floor', async ({
    assert,
  }) => {
    const manifest = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8')
    ) as { peerDependencies: Record<string, string> }
    for (const [name, setupRange] of Object.entries(supportedDependencyRanges)) {
      const peerRange = manifest.peerDependencies[name]
      if (!peerRange) continue
      assert.equal(setupRange.range, peerRange, `${name} setup range must match peerDependencies`)
      for (const branch of peerRange.split('||').map((part) => part.trim())) {
        const match = branch.match(/^\^(\d+)\.(\d+)\.(\d+)$/)
        assert.isNotNull(match, `Expected caret range for ${name}: ${branch}`)
        const [major, minor, patch] = match!.slice(1).map(Number)
        assert.isTrue(
          setupRange.supports(`${major}.${minor}.${patch}`),
          `${name} must support peer floor ${major}.${minor}.${patch}`
        )
        const below =
          patch > 0
            ? `${major}.${minor}.${patch - 1}`
            : minor > 0
              ? `${major}.${minor - 1}.99`
              : `${major - 1}.99.99`
        assert.isFalse(
          setupRange.supports(below),
          `${name} must reject version below peer floor ${below}`
        )
      }
    }
    await withFixture(async (choices, state) => {
      state.installedVersions['@adonisjs/auth'] = '10.0.0'
      const supported = await planSetup(choices, state)
      assert.notInclude(
        supported.diagnostics.map(({ field }) => field),
        'dependencies.@adonisjs/auth'
      )
      state.installedVersions['@adonisjs/auth'] = '9.9.9'
      const unsupported = await planSetup(choices, state)
      assert.include(
        unsupported.diagnostics.map(({ field }) => field),
        'dependencies.@adonisjs/auth'
      )
    })
  })
})
