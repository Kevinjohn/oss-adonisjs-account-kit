import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { inspectSetup } from '../src/setup/inspect.ts'
import { planSetup } from './helpers/plan_setup.ts'
import { applySetup } from '../src/setup/apply.ts'
import { fixture, registerSetupTeardown } from './helpers/setup_project_fixture.ts'

test.group('setup generated package imports', (group) => {
  registerSetupTeardown(group)

  test('blocks when package.json omits #services/* or #middleware/* aliases emitted by planned files', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const manifestPath = join(root, 'package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))

    manifest.imports = {
      '#models/*': './app/models/*.js',
      '#database/*': './database/*.js',
      '#middleware/*': './app/middleware/*.js',
    }
    await writeFile(manifestPath, JSON.stringify(manifest))
    const missingServices = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const serviceMessages = missingServices.diagnostics
      .filter(({ field, severity }) => field === 'package.json' && severity === 'error')
      .map(({ message }) => message)
    assert.isTrue(
      serviceMessages.some((message) => message.includes('#services/account_kit_guard'))
    )
    assert.isTrue(
      serviceMessages.some((message) => message.includes('#services/account_kit_policy'))
    )
    assert.isTrue(
      serviceMessages.some((message) => message.includes('#services/account_kit_notifications'))
    )
    assert.isFalse(
      serviceMessages.some((message) =>
        message.includes('#middleware/account_kit_proof_headers_middleware')
      )
    )
    await assert.rejects(() => applySetup(root, missingServices), /blocking diagnostics/)

    manifest.imports = {
      '#models/*': './app/models/*.js',
      '#database/*': './database/*.js',
      '#services/*': './app/services/*.js',
    }
    await writeFile(manifestPath, JSON.stringify(manifest))
    const missingMiddleware = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isTrue(
      missingMiddleware.diagnostics.some(
        ({ field, severity, message }) =>
          field === 'package.json' &&
          severity === 'error' &&
          message.includes('#middleware/account_kit_proof_headers_middleware')
      )
    )
  })

  test('honours exact maps and rejects overlapping patterns for generated aliases', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const manifestPath = join(root, 'package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))

    manifest.imports = {
      '#models/*': './app/models/*.js',
      '#database/*': './database/*.js',
      '#services/account_kit_guard': './app/services/account_kit_guard.js',
      '#services/account_kit_policy': './app/services/account_kit_policy.js',
      '#services/account_kit_notifications': './app/services/account_kit_notifications.js',
      '#middleware/account_kit_proof_headers_middleware':
        './app/middleware/account_kit_proof_headers_middleware.js',
    }
    await writeFile(manifestPath, JSON.stringify(manifest))
    const exactPlan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(
      exactPlan.diagnostics.some(({ field }) => field === 'package.json'),
      JSON.stringify(exactPlan.diagnostics)
    )

    manifest.imports = {
      '#models/*': './app/models/*.js',
      '#database/*': './database/*.js',
      '#services/*': './app/services/*.js',
      '#services/account_kit_*': './elsewhere/*.js',
      '#middleware/*': './app/middleware/*.js',
    }
    await writeFile(manifestPath, JSON.stringify(manifest))
    const overlapping = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isTrue(
      overlapping.diagnostics.some(
        ({ field, severity, message }) =>
          field === 'package.json' &&
          severity === 'error' &&
          message.includes('#services/account_kit_guard')
      )
    )
  })

  test('services-only plan that emits neither #services/* nor #middleware/* passes without them', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const manifestPath = join(root, 'package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.imports = { '#models/*': './app/models/*.js' }
    await writeFile(manifestPath, JSON.stringify(manifest))

    choices.mode = 'services'
    choices.features = ['accountDeletion']
    choices.managed = []
    choices.authentication = null
    choices.policy.accessRestrictionHook = false
    choices.mail.destinations = {}

    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(
      plan.diagnostics.some(({ field }) => field === 'package.json'),
      JSON.stringify(plan.diagnostics)
    )
  })
})
