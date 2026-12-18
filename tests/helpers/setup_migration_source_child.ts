import { strict as assert } from 'node:assert'
import { rm } from 'node:fs/promises'
import { mock } from 'node:test'
import { Application } from '@adonisjs/core/app'
import { IgnitorFactory } from '@adonisjs/core/factories'
import { fixture } from './setup_project_fixture.ts'
import { inspectSetup } from '../../src/setup/inspect.ts'
import { planSetup } from '../../src/setup/plan.ts'
import { buildMigrationTemplateData } from '../../src/setup/migration_definitions.ts'
import {
  createMigrationRenderer,
  migrationContent,
  requireMigrationTemplatePath,
} from '../../src/setup/migration_source.ts'

const ignitor = new IgnitorFactory()
  .withCoreProviders()
  .withCoreConfig()
  .create(new URL('../../', import.meta.url))
const app = ignitor.createApp('console')
try {
  await app.init()
  await app.boot()
  const appService = await import('@adonisjs/core/services/app')
  assert.strictEqual(appService.default, app)

  const failure = new Error('Stub application initialization failed')
  let failNext = false
  const init = Application.prototype.init
  const initialized = mock.method(Application.prototype, 'init', async function (this: typeof app) {
    if (failNext) {
      failNext = false
      throw failure
    }
    await init.call(this)
  })

  const { root, choices } = await fixture()
  try {
    const state = await inspectSetup(root)
    const blockedPlan = await planSetup(choices, {
      ...state,
      migrationDirectoryError: 'Fixture blocks migration output',
    })
    assert.equal(blockedPlan.changes.filter(({ migration }) => migration).length, 0)
    assert.equal(initialized.mock.callCount(), 0)

    const firstPlan = await planSetup(choices, state)
    assert.ok(firstPlan.changes.filter(({ migration }) => migration).length > 1)
    assert.equal(initialized.mock.callCount(), 1)
    const secondPlan = await planSetup(choices, state)
    assert.ok(secondPlan.changes.filter(({ migration }) => migration).length > 1)
    assert.equal(initialized.mock.callCount(), 2)
    assert.strictEqual(appService.default, app)

    const path = await requireMigrationTemplatePath('create_password_reset_tokens')
    const schema = buildMigrationTemplateData('members')
    const render = createMigrationRenderer()
    assert.equal(initialized.mock.callCount(), 2)
    failNext = true
    await assert.rejects(
      () => render(path, schema),
      (error) => error === failure
    )
    assert.equal(initialized.mock.callCount(), 3)
    const rendered = await render(path, schema)
    assert.match(rendered, /members/)
    assert.equal(initialized.mock.callCount(), 4)
    assert.equal(await render(path, schema), rendered)
    assert.equal(initialized.mock.callCount(), 4)
    assert.strictEqual(appService.default, app)

    assert.equal(await migrationContent(path, schema), rendered)
    assert.equal(initialized.mock.callCount(), 5)
    assert.strictEqual(appService.default, app)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
} finally {
  mock.restoreAll()
  await ignitor.terminate()
}
