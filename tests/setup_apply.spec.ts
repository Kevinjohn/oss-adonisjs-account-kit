import {
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { E_ACCOUNT_KIT_SETUP_APPLY_INTERRUPTED } from '../src/errors.ts'
import ts from 'typescript'
import {
  generateAccessMiddlewareSource,
  generateAllyConfigSource,
  generateManagedGuardSource,
} from '../src/setup/generated_sources.ts'
import { inspectSetup } from '../src/setup/inspect.ts'
import { planSetup } from './helpers/plan_setup.ts'
import { applySetup } from '../src/setup/apply.ts'
import { collectSetupChoices } from '../src/setup/prompts.ts'
import { requireSetupChoices } from '../src/setup/parse.ts'
import {
  generateDisabledRoutesSource,
  readRetainedSetupChoices,
} from '../src/setup/generated_routes.ts'
import { retiredManagedGuardSource } from '../src/setup/generated_http.ts'
import { stampOwnedFile, stripOwnedFileMarker } from '../src/setup/owned_file_marker.ts'
import { cleanupRoots, fixture, registerSetupTeardown } from './helpers/setup_project_fixture.ts'
import type { SetupPlan } from '../src/setup/types.ts'
import { stock } from './helpers/native_starter_fixture.ts'

async function snapshotDestinations(root: string, changes: SetupPlan['changes']) {
  return Promise.all(
    changes.map(async ({ path }) => {
      try {
        return { path, content: await readFile(join(root, path)) }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        return { path, content: null }
      }
    })
  )
}

test.group('setup apply', (group) => {
  registerSetupTeardown(group)

  test('refuses every differing file before writing any planned file', async ({ assert }) => {
    const { root, choices } = await fixture()
    await writeFile(join(root, '.env.account-kit.example'), 'owner value\n')
    const state = await inspectSetup(root)
    const plan = await planSetup(choices, state, { apply: true, timestamp: 1234 })
    assert.include(
      plan.diagnostics.map(({ field }) => field),
      '.env.account-kit.example'
    )
    for (const prefix of ['start/', 'app/', 'config/', 'database/migrations/'])
      assert.isTrue(
        plan.changes.some(({ path }) => path.startsWith(prefix)),
        prefix
      )
    const before = await snapshotDestinations(root, plan.changes)
    await assert.rejects(() => applySetup(root, plan), /Setup has blocking diagnostics/)
    assert.deepEqual(await snapshotDestinations(root, plan.changes), before)
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
    assert.equal(await readFile(join(root, '.env.account-kit.example'), 'utf8'), 'owner value\n')
  })

  test('an omitted required planner output cannot appear generated on replay', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const first = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, first)
    const before = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    assert.isTrue(before.readiness.configurationGenerated)
    await writeFile(join(root, 'start/kernel.ts'), 'export const router = [')
    const broken = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    assert.isUndefined(broken.changes.find(({ path }) => path === 'start/kernel.ts'))
    assert.isFalse(broken.readiness.configurationGenerated)
  })

  test('retirement preserves callable exports, denies stale imports and restores only owned files', async ({
    assert,
  }) => {
    const { choices, root } = await fixture()
    const previous = structuredClone(choices)
    previous.social = {
      status: 'enabled',
      providers: ['github'],
      callbackOriginEnv: 'ACCOUNT_KIT_SOCIAL_ORIGIN',
      callbackPath: '/account/auth/oauth/{provider}/callback',
      credentials: {
        github: { clientIdEnv: 'GITHUB_CLIENT_ID', clientSecretEnv: 'GITHUB_CLIENT_SECRET' },
      },
    }
    previous.features.push('registration', 'emailVerification', 'socialAuthentication')
    previous.managed.push('socialAuthentication')
    const guard = 'app/services/account_kit_guard.ts'
    const access = 'app/middleware/account_kit_access_middleware.ts'
    const ally = 'config/ally.ts'
    const paths = [guard, access, ally]
    await mkdir(join(root, 'app/middleware'), { recursive: true })
    await writeFile(join(root, 'config/account_kit_setup.json'), JSON.stringify(previous))
    for (const [path, content] of [
      [guard, generateManagedGuardSource(previous)],
      [access, generateAccessMiddlewareSource(previous)],
      [ally, generateAllyConfigSource(previous)],
    ])
      await writeFile(join(root, path), content)
    choices.authentication = null
    choices.managed = []
    choices.policy.accessRestrictionHook = false
    const options = {
      apply: true,
      timestamp: 1234,
      retirementMaintenanceWindow: true,
      retirementImpact: {
        inspectedAccounts: 1,
        affectedAccounts: 0,
        checkedAt: '2026-11-04T00:00:00.000Z',
      },
    }
    const retired = await planSetup(choices, await inspectSetup(root), options)
    assert.deepEqual(
      retired.changes.filter(({ path }) => paths.includes(path)).map(({ action }) => action),
      ['update', 'update', 'update']
    )
    await applySetup(root, retired)

    const errors = new URL('../src/errors.ts', import.meta.url).href
    const importGenerated = async (path: string) => {
      const source = await readFile(join(root, path), 'utf8')
      const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
      return import(
        `data:text/javascript,${encodeURIComponent(compiled.replace('@kevinjohn/adonisjs-account-kit/errors', errors))}`
      )
    }
    const { accountKitGuard } = await importGenerated(guard)
    const { default: Middleware } = await importGenerated(access)
    assert.throws(() => accountKitGuard.forRequest({}), /session/i)
    await assert.rejects(() => accountKitGuard.current({}), /session/i)
    let forwarded = false
    await assert.rejects(
      () =>
        new Middleware().handle({}, async () => {
          forwarded = true
        }),
      /session/i
    )
    assert.isFalse(forwarded)
    assert.include(await readFile(join(root, ally), 'utf8'), 'export default defineConfig({})')

    await writeFile(
      join(root, access),
      (await readFile(join(root, access), 'utf8')) + '// edited middleware\n'
    )
    const restored = await planSetup(previous, await inspectSetup(root), options)
    assert.equal(restored.changes.find(({ path }) => path === guard)?.action, 'update')
    assert.equal(restored.changes.find(({ path }) => path === ally)?.action, 'update')
    assert.equal(restored.changes.find(({ path }) => path === access)?.action, 'conflict')
  })

  test('refuses disappeared unchanged and conflicting destinations before writing')
    .with(['unchanged', 'conflict'] as const)
    .run(async ({ assert }, action) => {
      const { root, choices } = await fixture()
      const plan = await planSetup(choices, await inspectSetup(root), {
        apply: true,
        timestamp: 1234,
      })
      const create = plan.changes.find(({ action: planned }) => planned === 'create')!
      const disappeared = 'config/diana_prince.ts'
      await writeFile(join(root, disappeared), '// Diana Prince\n')
      plan.changes = [
        create,
        { path: disappeared, action, content: '// Diana Prince\n', reason: 'Existing fixture' },
      ]
      await rm(join(root, disappeared))
      await assert.rejects(
        () => applySetup(root, plan),
        /Setup conflict at config\/diana_prince.ts: application file disappeared/
      )
      assert.deepEqual(await snapshotDestinations(root, plan.changes), [
        { path: create.path, content: null },
        { path: disappeared, content: null },
      ])
    })

  test('an interrupted apply names the files already written and a rerun finishes the rest', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const publishable = plan.changes.filter(({ action }) => action !== 'unchanged')
    assert.isAtLeast(publishable.length, 3)
    const injected = new Error('injected interruption')
    let calls = 0
    const error = (await applySetup(root, plan, {
      beforePublish: async () => {
        if (++calls === 2) throw injected
      },
    }).then(
      () => assert.fail('expected rejection'),
      (caught) => caught
    )) as Error & { written: string[] }
    assert.deepEqual(error.written, [publishable[0].path])
    assert.include(error.message, publishable[0].path)
    assert.include(error.message, 'injected interruption')
    assert.strictEqual(error.cause, injected)
    const rerun = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const written = await applySetup(root, rerun)
    assert.deepEqual(
      written,
      publishable.slice(1).map(({ path }) => path)
    )
  })

  test('a failure before any file is written rejects with the original error', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const injected = new Error('first file failure')
    const error = (await applySetup(root, plan, {
      beforePublish: async () => {
        throw injected
      },
    }).then(
      () => assert.fail('expected rejection'),
      (caught) => caught
    )) as Error & { written?: string[] }
    assert.strictEqual(error, injected)
    assert.isUndefined(error.written)
  })

  test('reports a file published before temporary-file cleanup fails', async ({ assert }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const publishedChange = plan.changes.find(({ action }) => action !== 'unchanged')!
    const originalRm = fsPromises.rm
    const cleanupFailure = new Error('temporary cleanup failed')
    let temporaryPath = ''
    fsPromises.rm = async (path, options) => {
      if (String(path).endsWith('.tmp')) {
        temporaryPath = String(path)
        throw cleanupFailure
      }
      return originalRm(path, options)
    }

    let error: (Error & { written: string[] }) | undefined
    try {
      error = (await applySetup(root, plan).then(
        () => assert.fail('expected rejection'),
        (caught) => caught
      )) as Error & { written: string[] }
    } finally {
      fsPromises.rm = originalRm
    }

    assert.isNotEmpty(temporaryPath)
    assert.deepEqual(error?.written, [publishedChange.path])
    assert.include(error?.message ?? '', publishedChange.path)
    assert.include(error?.message ?? '', cleanupFailure.message)
    assert.strictEqual(error?.cause, cleanupFailure)
    assert.equal(await readFile(join(root, publishedChange.path), 'utf8'), publishedChange.content)
    assert.deepEqual(
      await applySetup(root, plan),
      plan.changes
        .filter(({ path, action }) => path !== publishedChange.path && action !== 'unchanged')
        .map(({ path }) => path)
    )
    await originalRm(temporaryPath, { force: true })
  })

  test('reports a later destination conflict before earlier cleanup failures', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const [published, pending] = plan.changes.filter(({ action }) => action === 'create')
    const unchanged = {
      path: 'config/diana_prince.ts',
      action: 'unchanged',
      content: '// Diana Prince\n',
      reason: 'Existing fixture',
    } as const
    await writeFile(join(root, unchanged.path), unchanged.content)
    plan.changes = [published, unchanged, pending]
    const originalRm = fsPromises.rm
    const tempFailure = new Error('temporary cleanup failed')
    const lockFailure = new Error('lock removal failed')
    fsPromises.rm = async (path, options) => {
      if (String(path).endsWith('.tmp')) throw tempFailure
      if (path === join(root, '.account-kit-setup.lock')) throw lockFailure
      return originalRm(path, options)
    }

    let error: unknown
    try {
      error = await applySetup(root, plan, {
        beforePublish: async () => originalRm(join(root, unchanged.path)),
      }).then(
        () => assert.fail('expected a destination conflict'),
        (caught: unknown) => caught
      )
    } finally {
      fsPromises.rm = originalRm
    }

    assert.instanceOf(error, E_ACCOUNT_KIT_SETUP_APPLY_INTERRUPTED)
    const interrupted = error as InstanceType<typeof E_ACCOUNT_KIT_SETUP_APPLY_INTERRUPTED>
    assert.deepEqual(interrupted.written, [published.path])
    assert.deepEqual(await snapshotDestinations(root, plan.changes), [
      { path: published.path, content: Buffer.from(published.content) },
      { path: unchanged.path, content: null },
      { path: pending.path, content: null },
    ])
    assert.instanceOf(interrupted.cause, AggregateError)
    const failure = interrupted.cause as AggregateError
    assert.equal(
      failure.errors[0].message,
      `Setup conflict at ${unchanged.path}: application file disappeared`
    )
    assert.strictEqual(failure.cause, failure.errors[0])
    assert.lengthOf(failure.errors, 3)
    assert.strictEqual(failure.errors[1], tempFailure)
    assert.strictEqual(failure.errors[2], lockFailure)
  })

  test('attempts both lock cleanups and preserves the apply failure', async ({ assert }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const lockPath = join(root, '.account-kit-setup.lock')
    const originalOpen = fsPromises.open
    const originalRm = fsPromises.rm
    const applyFailure = new Error('apply failed')
    const closeFailure = new Error('lock close failed')
    const removeFailure = new Error('lock removal failed')
    let lockRemovalAttempted = false
    fsPromises.open = async (...args) => {
      const handle = await originalOpen(...args)
      if (String(args[0]) !== lockPath) return handle
      return new Proxy(handle, {
        get(target, property, receiver) {
          if (property === 'close')
            return async () => {
              await target.close()
              throw closeFailure
            }
          return Reflect.get(target, property, receiver)
        },
      })
    }
    fsPromises.rm = async (path, options) => {
      if (String(path) === lockPath) {
        lockRemovalAttempted = true
        throw removeFailure
      }
      return originalRm(path, options)
    }

    let error: AggregateError | undefined
    try {
      error = (await applySetup(root, plan, {
        beforePublish: async () => {
          throw applyFailure
        },
      }).then(
        () => assert.fail('expected rejection'),
        (caught) => caught
      )) as AggregateError
    } finally {
      fsPromises.open = originalOpen
      fsPromises.rm = originalRm
    }

    assert.isTrue(lockRemovalAttempted)
    assert.instanceOf(error, AggregateError)
    assert.strictEqual(error?.cause, applyFailure)
    assert.include(error?.errors ?? [], applyFailure)
    assert.include(error?.errors ?? [], closeFailure)
    assert.include(error?.errors ?? [], removeFailure)
  })

  test('reports lock cleanup failures after every planned file is published', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const lockPath = join(root, '.account-kit-setup.lock')
    const originalOpen = fsPromises.open
    const originalRm = fsPromises.rm
    const closeFailure = new Error('lock close failed after publication')
    const removeFailure = new Error('lock removal failed after publication')
    fsPromises.open = async (...args) => {
      const handle = await originalOpen(...args)
      if (String(args[0]) === lockPath) {
        const close = handle.close.bind(handle)
        handle.close = async () => {
          await close()
          throw closeFailure
        }
      }
      return handle
    }
    fsPromises.rm = async (path, options) => {
      if (String(path) === lockPath) throw removeFailure
      return originalRm(path, options)
    }
    let error: unknown
    try {
      error = await applySetup(root, plan).then(
        () => assert.fail('expected cleanup rejection'),
        (caught: unknown) => caught
      )
    } finally {
      fsPromises.open = originalOpen
      fsPromises.rm = originalRm
    }
    assert.instanceOf(error, AggregateError)
    const cleanup = error as AggregateError
    assert.strictEqual(cleanup.cause, closeFailure)
    assert.deepEqual(cleanup.errors, [closeFailure, removeFailure])
    assert.deepEqual(
      await snapshotDestinations(root, plan.changes),
      plan.changes.map(({ path, content }) => ({ path, content: Buffer.from(content) }))
    )
    await originalRm(lockPath)
    assert.deepEqual(await applySetup(root, plan), [])
  })

  test('preserves a temporary cleanup failure after the last file is published', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const publishedChange = plan.changes.at(-1)!
    const unchanged = plan.changes.find(({ path }) => path === 'config/account_kit.ts')!
    await writeFile(join(root, unchanged.path), unchanged.content)
    plan.changes = [publishedChange, { ...unchanged, action: 'unchanged' }]
    const originalRm = fsPromises.rm
    const cleanupFailure = new Error('temporary cleanup failed after publication')
    fsPromises.rm = async (path, options) => {
      if (String(path).endsWith('.tmp')) throw cleanupFailure
      return originalRm(path, options)
    }
    try {
      const error: unknown = await applySetup(root, plan).then(
        () => assert.fail('expected cleanup rejection'),
        (caught: unknown) => caught
      )
      assert.strictEqual(error, cleanupFailure)
    } finally {
      fsPromises.rm = originalRm
    }
    assert.equal(await readFile(join(root, publishedChange.path), 'utf8'), publishedChange.content)
    assert.deepEqual(await applySetup(root, plan), [])
  })

  test('replays an interrupted run and leaves application files untouched', async ({ assert }) => {
    const { root, choices } = await fixture()
    const originalRoutes = await readFile(join(root, 'start/routes.ts'), 'utf8')
    const first = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(first.diagnostics.some(({ severity }) => severity === 'error'))
    await writeFile(join(root, first.changes[0].path), first.changes[0].content)
    const resumed = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(resumed.changes[0].action, 'unchanged')
    const written = await applySetup(root, resumed)
    assert.lengthOf(written, 22)
    assert.include(await readFile(join(root, 'start/routes.ts'), 'utf8'), originalRoutes.trim())
    assert.include(
      await readFile(join(root, 'start/routes.ts'), 'utf8'),
      "import './account_kit_routes.js'"
    )
    const repeated = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 4321,
    })
    assert.isTrue(repeated.changes.every(({ action }) => action === 'unchanged'))
    assert.deepEqual(await applySetup(root, repeated), [])
  })

  test('after apply, an edited config or an older migration is kept, not a conflict', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const first = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, first)
    const config = join(root, 'config/account_kit.ts')
    await writeFile(config, `${await readFile(config, 'utf8')}// owner edit\n`)
    const migration = first.changes.find(({ path }) =>
      path.endsWith('_account_kit_create_password_reset_tokens.ts')
    )!
    await writeFile(join(root, migration.path), `${migration.content}// older version\n`)
    const again = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 4321,
    })
    assert.isFalse(again.diagnostics.some(({ severity }) => severity === 'error'))
    for (const path of ['config/account_kit.ts', migration.path]) {
      assert.equal(again.changes.find((change) => change.path === path)?.action, 'unchanged')
      assert.isTrue(
        again.diagnostics.some((item) => item.field === path && item.severity === 'action'),
        path
      )
    }
    await applySetup(root, again)
    assert.include(await readFile(config, 'utf8'), '// owner edit')

    // A changed choice still refuses to overwrite the edited config.
    const changed = requireSetupChoices({ ...choices, routePrefix: '/api/v2' })
    const reconfigured = await planSetup(changed, await inspectSetup(root), { apply: true })
    assert.equal(
      reconfigured.changes.find(({ path }) => path === 'config/account_kit.ts')?.action,
      'conflict'
    )
  })

  test('legacy 0.16.0 saved choices with empty unverifiedActions stay unchanged under check and no-op interactive rerun', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const first = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, first)
    const savedPath = join(root, 'config/account_kit_setup.json')
    const legacySaved = JSON.parse(await readFile(savedPath, 'utf8'))
    legacySaved.policy.unverifiedActions = []
    await writeFile(savedPath, `${JSON.stringify(legacySaved, null, 2)}\n`)

    const untouchedState = await inspectSetup(root)
    assert.deepEqual(untouchedState.existingChoices?.policy.unverifiedActions, [])
    const rerunChoices = await collectSetupChoices(
      async () => '',
      () => {},
      untouchedState.existingChoices!
    )
    assert.deepEqual(rerunChoices.policy.unverifiedActions, [
      'logout',
      'verificationResend',
      'passwordReset',
    ])

    for (const plan of [
      await planSetup(untouchedState.existingChoices!, untouchedState, { timestamp: 4321 }),
      await planSetup(rerunChoices, untouchedState, { timestamp: 4321 }),
    ]) {
      assert.deepEqual(plan.differences, [])
      assert.equal(
        plan.changes.find(({ path }) => path === 'config/account_kit_setup.json')?.action,
        'unchanged'
      )
      assert.isTrue(plan.readiness.configurationGenerated)
      assert.isTrue(plan.readiness.configurationValid)
    }

    const configPath = join(root, 'config/account_kit.ts')
    await writeFile(configPath, `${await readFile(configPath, 'utf8')}// owner edit\n`)
    const editedState = await inspectSetup(root)

    for (const plan of [
      await planSetup(editedState.existingChoices!, editedState, { timestamp: 4321 }),
      await planSetup(rerunChoices, editedState, { timestamp: 4321 }),
    ]) {
      assert.deepEqual(plan.differences, [])
      assert.isFalse(plan.diagnostics.some(({ severity }) => severity === 'error'))
      assert.equal(
        plan.changes.find(({ path }) => path === 'config/account_kit.ts')?.action,
        'unchanged'
      )
      assert.isTrue(
        plan.diagnostics.some(
          ({ field, severity }) => field === 'config/account_kit.ts' && severity === 'action'
        )
      )
      assert.equal(
        plan.changes.find(({ path }) => path === 'config/account_kit_setup.json')?.action,
        'unchanged'
      )
      assert.isTrue(plan.readiness.configurationGenerated)
      assert.isTrue(plan.readiness.configurationValid)
    }

    const changed = requireSetupChoices({ ...rerunChoices, routePrefix: '/api/v2' })
    const reconfigured = await planSetup(changed, editedState, { apply: true, timestamp: 4321 })
    assert.deepEqual(reconfigured.differences, ['routePrefix'])
    assert.equal(
      reconfigured.changes.find(({ path }) => path === 'config/account_kit.ts')?.action,
      'conflict'
    )
    const savedUpdate = reconfigured.changes.find(
      ({ path }) => path === 'config/account_kit_setup.json'
    )
    assert.equal(savedUpdate?.action, 'update')
    assert.deepEqual(JSON.parse(savedUpdate!.content).policy.unverifiedActions, [
      'logout',
      'verificationResend',
      'passwordReset',
    ])
  })

  test('updates an unedited guided config generated before origin labels', async ({ assert }) => {
    const { root, choices } = await fixture()
    const first = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, first)
    const config = join(root, 'config/account_kit.ts')
    const current = await readFile(config, 'utf8')
    const legacy = stripOwnedFileMarker('config/account_kit.ts', current).replace(
      /^ {4}backendOriginSetting: .*\n/m,
      ''
    )
    assert.notEqual(legacy, stripOwnedFileMarker('config/account_kit.ts', current))
    await writeFile(config, legacy)

    const changed = requireSetupChoices({ ...choices, routePrefix: '/api/v2' })
    const plan = await planSetup(changed, await inspectSetup(root), { apply: true })
    const change = plan.changes.find(({ path }) => path === 'config/account_kit.ts')
    assert.equal(change?.action, 'update')
    await applySetup(root, plan)
    assert.include(await readFile(config, 'utf8'), 'backendOriginSetting:')
  })

  test('plans and applies a stock schema-composed starter with inert routes until application revocation is verified', async ({
    assert,
  }) => {
    const { root } = await fixture()
    const choices = requireSetupChoices(
      JSON.parse(
        await readFile(
          new URL('./fixtures/native_starter/setup-choices.json', import.meta.url),
          'utf8'
        )
      )
    )
    for (const path of [
      'config/auth.ts',
      'config/mail.ts',
      'config/limiter.ts',
      'app/models/user.ts',
      'database/schema.ts',
    ]) {
      await mkdir(join(root, path.substring(0, path.lastIndexOf('/'))), { recursive: true })
      await writeFile(join(root, path), await stock(path))
    }
    await writeFile(join(root, '.env'), 'MAIL_MAILER=smtp\nLIMITER_STORE=database\n')
    await mkdir(join(root, 'node_modules/@adonisjs/mail'), { recursive: true })
    await writeFile(
      join(root, 'node_modules/@adonisjs/mail/package.json'),
      JSON.stringify({ name: '@adonisjs/mail', version: '10.0.0' })
    )
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    manifest.dependencies['@adonisjs/mail'] = '10'
    manifest.imports = {
      '#models/*': './app/models/*.js',
      '#database/*': './database/*.js',
      '#services/*': './app/services/*.js',
      '#middleware/*': './app/middleware/*.js',
    }
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest))
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(
      plan.diagnostics.some(({ severity }) => severity === 'error'),
      JSON.stringify(plan.diagnostics)
    )
    assert.isTrue(
      plan.diagnostics.some(
        ({ field, severity }) =>
          field === 'authentication.applicationRouteRevocation' && severity === 'action'
      )
    )
    assert.deepEqual(plan.endpointLocations, [])
    assert.isFalse(
      plan.changes
        .find(({ path }) => path === 'start/account_kit_routes.ts')
        ?.content.includes('managedRoutes.register(')
    )
    await applySetup(root, plan)
    assert.notInclude(
      await readFile(join(root, 'start/account_kit_routes.ts'), 'utf8'),
      'managedRoutes.register('
    )
    const replay = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(
      replay.diagnostics.some(({ severity }) => severity === 'error'),
      JSON.stringify(replay.diagnostics)
    )
    assert.isTrue(replay.changes.every(({ action }) => action === 'unchanged'))
    assert.deepEqual(await applySetup(root, replay), [])
    const activeChoices = structuredClone(choices)
    activeChoices.authentication!.applicationRouteRevocation = true
    const activation = await planSetup(activeChoices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(
      activation.diagnostics.some(({ severity }) => severity === 'error'),
      JSON.stringify(activation.diagnostics)
    )
    assert.include(
      activation.changes.find(({ path }) => path === 'start/account_kit_routes.ts')?.content,
      'managedRoutes.register('
    )
    assert.equal(
      activation.changes.find(({ path }) => path === 'start/account_kit_routes.ts')?.action,
      'update'
    )
    await applySetup(root, activation)
    assert.include(
      await readFile(join(root, 'start/account_kit_routes.ts'), 'utf8'),
      'managedRoutes.register('
    )
    assert.isFalse(activation.readiness.workflowVerified)
    const tokenChoices = structuredClone(activeChoices)
    tokenChoices.authentication = {
      strategy: 'access_tokens',
      guard: 'api',
      token: { revocation: true, lifetime: '1d', abilities: ['*'] },
      applicationRouteRevocation: true,
    }
    const tokenPlan = await planSetup(tokenChoices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(
      tokenPlan.diagnostics.some(({ severity }) => severity === 'error'),
      JSON.stringify(tokenPlan.diagnostics)
    )
  })

  test('a conflict introduced after planning still stops before the first write', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const last = plan.changes.find(({ path }) => path.includes('_account_kit_'))!
    await mkdir(join(root, 'database/migrations'), { recursive: true })
    await writeFile(join(root, last.path), '// owner changed this migration\n')
    const before = await snapshotDestinations(root, plan.changes)
    await assert.rejects(() => applySetup(root, plan), /Setup conflict/)
    assert.deepEqual(await snapshotDestinations(root, plan.changes), before)
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.json')
    assert.equal(await readFile(join(root, last.path), 'utf8'), '// owner changed this migration\n')
  })

  test('apply rejects a destination symlink before writing and preserves its target', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const outside = await mkdtemp(join(tmpdir(), 'account-setup-leaf-target-'))
    cleanupRoots.push(outside)
    const external = join(outside, 'owner.txt')
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(plan.diagnostics.some(({ severity }) => severity === 'error'))
    const change = plan.changes.find(({ path }) => path === 'config/account_kit_setup.json')!
    assert.equal(change.action, 'create')
    const linked = join(root, change.path)
    await writeFile(external, change.content)
    await symlink(external, linked)
    const before = await readdir(join(root, 'config'))
    await assert.rejects(() => applySetup(root, plan), /non-regular file/)
    assert.deepEqual(await readdir(join(root, 'config')), before)
    const linkedStat = await lstat(linked)
    assert.isTrue(linkedStat.isSymbolicLink())
    assert.equal(await readlink(linked), external)
    assert.equal(await readFile(external, 'utf8'), change.content)
    assert.notInclude(await readdir(root), '.account-kit-setup.lock')
  })

  test('temporary write failure stays unpublished and a competing create is never replaced', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const ordinary = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const target = 'app/atomic_account_kit_probe.txt'
    const plan = {
      ...ordinary,
      changes: [
        {
          path: target,
          action: 'create' as const,
          content: 'complete content\n',
          reason: 'Exercise atomic publication',
        },
      ],
    }
    await assert.rejects(
      () =>
        applySetup(root, plan, {
          beforePublish: async (temp) => {
            await writeFile(temp, 'partial')
            throw new Error('injected interruption')
          },
        }),
      /injected interruption/
    )
    const appFiles = await readdir(join(root, 'app'))
    assert.notInclude(appFiles, 'atomic_account_kit_probe.txt')
    assert.isFalse(appFiles.some((name) => name.includes('.account-kit-')))
    await assert.rejects(
      () =>
        applySetup(root, plan, {
          beforePublish: async (_temp, destination) => {
            await writeFile(destination, 'owner content\n')
          },
        }),
      /EEXIST/
    )
    assert.equal(await readFile(join(root, target), 'utf8'), 'owner content\n')
  })

  test('persisted named exclusion supports an application-owned replacement across preview, apply and check', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.managedExcept = ['auth.passwordReset.request']
    await writeFile(
      join(root, 'start/routes.ts'),
      "import router from '@adonisjs/core/services/router'\nrouter.post('/account/auth/password-reset', handler)\n"
    )
    const preview = await planSetup(choices, await inspectSetup(root), { timestamp: 1234 })
    assert.notInclude(
      preview.diagnostics.map(({ field }) => field),
      'routePrefix'
    )
    assert.notInclude(preview.endpoints, 'auth.passwordReset.request')
    assert.include(preview.endpoints, 'auth.passwordReset.inspect')
    const applied = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, applied)
    const persisted = await inspectSetup(root)
    assert.deepEqual(persisted.existingChoices?.managedExcept, ['auth.passwordReset.request'])
    assert.include(
      persisted.files['start/account_kit_routes.ts'],
      'except: ["auth.passwordReset.request"]'
    )
    const checked = await planSetup(persisted.existingChoices!, persisted, { timestamp: 1234 })
    assert.isFalse(checked.diagnostics.some(({ severity }) => severity === 'error'))
    assert.isTrue(checked.changes.every(({ action }) => action === 'unchanged'))
    choices.managedExcept = ['auth.passwordReset.request', 'auth.passwordReset.request']
    const invalid = await planSetup(choices, persisted)
    assert.include(
      invalid.diagnostics.map(({ field }) => field),
      'managedExcept'
    )
  })

  test('reconfiguration reports changed fields and updates only owned files', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const initial = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, initial)
    const routesBefore = await readFile(join(root, 'start/routes.ts'), 'utf8')
    choices.routePrefix = '/members'
    const next = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 4321,
    })
    assert.include(next.differences, 'routePrefix')
    assert.equal(
      next.changes.find(({ path }) => path === 'config/account_kit_setup.json')!.action,
      'update'
    )
    assert.equal(
      next.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!.action,
      'update'
    )
    await applySetup(root, next)
    assert.equal(await readFile(join(root, 'start/routes.ts'), 'utf8'), routesBefore)
    assert.include(await readFile(join(root, 'start/account_kit_routes.ts'), 'utf8'), '"/members"')
  })

  test('disabling the last managed group retires its mount while keeping application routes', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const initial = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, initial)
    const routesBefore = await readFile(join(root, 'start/routes.ts'), 'utf8')
    choices.managed = []
    const next = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const mount = next.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!
    assert.equal(mount.action, 'update')
    assert.notInclude(mount.content, 'managedRoutes.register')
    await applySetup(root, next)
    assert.equal(await readFile(join(root, 'start/routes.ts'), 'utf8'), routesBefore)
    assert.equal(await readFile(join(root, 'start/account_kit_routes.ts'), 'utf8'), mount.content)
    assert.deepEqual(next.endpoints, [])
    choices.managed = ['passwordReset']
    choices.authentication = {
      strategy: 'access_tokens',
      guard: 'api',
      token: { revocation: true, lifetime: '7d', abilities: ['*'] },
      applicationRouteRevocation: choices.authentication!.applicationRouteRevocation,
    }
    const enabled = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(
      enabled.changes.find(({ path }) => path === 'start/account_kit_routes.ts')!.action,
      'update'
    )
    await applySetup(root, enabled)
    assert.include(
      await readFile(join(root, 'start/account_kit_routes.ts'), 'utf8'),
      'managedRoutes.register'
    )
  })

  test('disabled choices retain exact owned baselines through re-enable and reject edits', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.features.push('emailVerification')
    choices.mail.destinations.emailVerification = 'account/verify'
    await applySetup(
      root,
      await planSetup(choices, await inspectSetup(root), { apply: true, timestamp: 1234 })
    )
    choices.managed = []
    choices.policy.verificationRequired = true
    choices.authentication = {
      strategy: 'access_tokens',
      guard: 'api',
      token: { revocation: true, lifetime: '1d', abilities: ['*'] },
      applicationRouteRevocation: choices.authentication!.applicationRouteRevocation,
    }
    const disabled = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(
      disabled.changes.find(({ path }) => path === 'app/services/account_kit_guard.ts')?.action,
      'update'
    )
    assert.equal(
      disabled.changes.find(
        ({ path }) => path === 'app/middleware/account_kit_access_middleware.ts'
      )?.action,
      'update'
    )
    await applySetup(root, disabled)
    choices.managed = ['passwordReset']
    const restored = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(restored.diagnostics.some(({ severity }) => severity === 'error'))
    await applySetup(root, restored)
    choices.managed = []
    choices.authentication = null
    const zero = { inspectedAccounts: 1, affectedAccounts: 0, checkedAt: new Date().toISOString() }
    await applySetup(
      root,
      await planSetup(choices, await inspectSetup(root), {
        apply: true,
        timestamp: 1234,
        retirementImpact: zero,
        retirementMaintenanceWindow: true,
      })
    )
    choices.authentication = {
      strategy: 'access_tokens',
      guard: 'api',
      token: { revocation: true, lifetime: '1d', abilities: ['*'] },
      applicationRouteRevocation: true,
    }
    choices.managed = ['passwordReset']
    const reenabling = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(reenabling.diagnostics.some(({ severity }) => severity === 'error'))
    await applySetup(root, reenabling)
    await writeFile(join(root, 'app/services/account_kit_guard.ts'), '// owner edit\n')
    choices.authentication.guard = 'web'
    const conflicted = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(
      conflicted.changes.find(({ path }) => path === 'app/services/account_kit_guard.ts')?.action,
      'conflict'
    )
  })

  test('a disabled-routes marker that lists the fixed user fields still re-enables', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await applySetup(
      root,
      await planSetup(choices, await inspectSetup(root), { apply: true, timestamp: 1234 })
    )
    const authentication = choices.authentication
    choices.managed = []
    choices.authentication = null
    const zero = { inspectedAccounts: 1, affectedAccounts: 0, checkedAt: new Date().toISOString() }
    await applySetup(
      root,
      await planSetup(choices, await inspectSetup(root), {
        apply: true,
        timestamp: 1234,
        retirementImpact: zero,
        retirementMaintenanceWindow: true,
      })
    )
    // Earlier versions recorded five fixed user fields in the marker's saved selection.
    const marker = join(root, 'start/account_kit_routes.ts')
    const source = await readFile(marker, 'utf8')
    const encoded = source.match(/selection: (\S+)\n/)![1]
    const previous = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    previous.user = {
      ...previous.user,
      connection: 'default',
      primaryKey: 'id',
      emailColumn: 'email',
      passwordColumn: 'password',
      verifiedColumn: 'email_verified_at',
    }
    await writeFile(marker, generateDisabledRoutesSource(previous))
    choices.authentication = authentication
    choices.managed = ['passwordReset']
    const reenabling = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(
      reenabling.changes.find(({ path }) => path === 'start/account_kit_routes.ts')?.action,
      'update'
    )
    assert.isFalse(reenabling.diagnostics.some(({ severity }) => severity === 'error'))
  })

  test('reconfiguration replay keeps old choices until dependent files finish', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await applySetup(
      root,
      await planSetup(choices, await inspectSetup(root), { apply: true, timestamp: 1234 })
    )
    choices.routePrefix = '/new-account'
    const proposed = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(proposed.changes.at(-1)?.path, 'config/account_kit_setup.json')
    const savedChoices = proposed.changes.at(-1)!
    const applications = proposed.changes.slice(0, -1)
    const injected = new Error('dependent file could not be published')
    const interrupted = await applySetup(
      root,
      { ...proposed, changes: [savedChoices, ...applications] },
      {
        beforePublish: async (_temporary, destination) => {
          if (destination !== join(root, savedChoices.path)) throw injected
        },
      }
    ).then(
      () => assert.fail('expected rejection'),
      (error: unknown) => error
    )
    assert.strictEqual(interrupted, injected)
    assert.equal(
      JSON.parse(await readFile(join(root, savedChoices.path), 'utf8')).routePrefix,
      '/account'
    )
    await applySetup(root, { ...proposed, changes: proposed.changes.slice(0, 2) })
    const retry = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(retry.diagnostics.some(({ severity }) => severity === 'error'))
    await applySetup(root, retry)
    assert.equal(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')).routePrefix,
      '/new-account'
    )
  })

  test('apply refuses a same-name migration added after planning and writes nothing', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const plan = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    const planned = plan.changes.find(({ migration }) => migration !== undefined)!
    assert.equal(planned.action, 'create')
    const { directory, name } = planned.migration!
    const added = `${directory}/9999_account_kit_${name}.ts`
    await mkdir(join(root, directory), { recursive: true })
    await writeFile(join(root, added), '// added by a teammate\n')
    const before = await snapshotDestinations(root, plan.changes)

    await assert.rejects(
      () => applySetup(root, plan),
      `Setup conflict at ${planned.path}: ${added} already provides ${name}; rerun setup to plan from it`
    )
    assert.deepEqual(await snapshotDestinations(root, plan.changes), before)
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.pending.json')
  })

  test('an interrupted reconfiguration records its target choices until they are saved', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    await applySetup(
      root,
      await planSetup(choices, await inspectSetup(root), { apply: true, timestamp: 1234 })
    )
    const saved = requireSetupChoices(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8'))
    )
    const target = structuredClone(choices)
    target.policy.password.minLength = 12
    const proposed = await planSetup(target, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.deepEqual(
      proposed.changes.filter(({ action }) => action === 'update').map(({ path }) => path),
      ['config/account_kit.ts', 'config/account_kit_setup.json']
    )
    const interrupted = await applySetup(root, proposed, {
      beforePublish: async (_temporary, destination) => {
        if (destination === join(root, 'config/account_kit_setup.json'))
          throw new Error('process stopped')
      },
    }).then(
      () => assert.fail('expected an interrupted apply'),
      (error: unknown) => error
    )
    assert.instanceOf(interrupted, E_ACCOUNT_KIT_SETUP_APPLY_INTERRUPTED)
    assert.deepEqual((interrupted as { written: string[] }).written, ['config/account_kit.ts'])
    assert.include(
      (interrupted as Error).message,
      'rerun setup with the choices in config/account_kit_setup.pending.json'
    )
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.pending.json'), 'utf8')),
      target
    )

    // `--check` plans the saved choices, which no longer describe the half-applied config.
    const checked = await planSetup(saved, await inspectSetup(root))
    assert.isFalse(checked.readiness.configurationValid)
    assert.include(
      checked.diagnostics.find(({ field }) => field === 'config/account_kit_setup.pending.json')
        ?.message ?? '',
      'node ace account-kit:setup --input=config/account_kit_setup.pending.json --apply'
    )

    // An owner edit made meanwhile is still a conflict when the target is resumed.
    const owned = 'start/account_kit_routes.ts'
    const original = await readFile(join(root, owned), 'utf8')
    await writeFile(join(root, owned), `${original}// owner edit\n`)
    const edited = await planSetup(target, await inspectSetup(root), { apply: true })
    assert.deepEqual(
      edited.diagnostics.filter(({ severity }) => severity === 'error').map(({ field }) => field),
      [owned]
    )

    await writeFile(join(root, owned), original)
    const resumed = await planSetup(target, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.deepEqual(
      resumed.diagnostics.filter(({ severity }) => severity === 'error'),
      []
    )
    // A retry that fails again before writing any new file must keep the pending record on disk.
    await assert.rejects(
      () =>
        applySetup(root, resumed, {
          beforePublish: async (_temporary, destination) => {
            if (destination === join(root, 'config/account_kit_setup.json'))
              throw new Error('process stopped again')
          },
        }),
      /process stopped again/
    )
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.pending.json'), 'utf8')),
      target
    )

    await applySetup(root, resumed)
    assert.deepEqual(
      JSON.parse(await readFile(join(root, 'config/account_kit_setup.json'), 'utf8')),
      target
    )
    assert.notInclude(await readdir(join(root, 'config')), 'account_kit_setup.pending.json')
    const settled = await planSetup(target, await inspectSetup(root))
    assert.isTrue(settled.readiness.configurationValid)
  })

  test('inspection refuses linked parent paths and reports a linked migration directory, and setup refuses an existing apply lock', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    const outside = await mkdtemp(join(tmpdir(), 'account-outside-'))
    cleanupRoots.push(outside)
    await rm(join(root, 'app/models'), { recursive: true })
    await symlink(outside, join(root, 'app/models'))
    await assert.rejects(
      async () => planSetup(choices, await inspectSetup(root)),
      /non-directory or symlink/
    )
    const other = await fixture()
    const plan = await planSetup(other.choices, await inspectSetup(other.root), {
      apply: true,
      timestamp: 1234,
    })
    await writeFile(join(other.root, '.account-kit-setup.lock'), 'held elsewhere\n')
    await assert.rejects(() => applySetup(other.root, plan), /already applying or was interrupted/)
    assert.notInclude(await readdir(join(other.root, 'config')), 'account_kit_setup.json')
    const migration = await fixture()
    await mkdir(join(migration.root, 'database'))
    await symlink(outside, join(migration.root, 'database/migrations'))
    const linked = await inspectSetup(migration.root)
    assert.match(linked.migrationDirectoryError!, /non-directory or symlink/)
    assert.equal(linked.migrationDirectoryErrorField, 'database/migrations')
  })

  test('setup-owned markers recognize older generated bodies, reject edits, and stamp unmarked current files', async ({
    assert,
  }) => {
    const { root, choices } = await fixture()
    choices.social = {
      status: 'enabled',
      providers: ['github'],
      callbackOriginEnv: 'ACCOUNT_KIT_SOCIAL_ORIGIN',
      callbackPath: '/account/auth/oauth/{provider}/callback',
      credentials: {
        github: { clientIdEnv: 'GITHUB_CLIENT_ID', clientSecretEnv: 'GITHUB_CLIENT_SECRET' },
      },
    }
    choices.features.push('registration', 'emailVerification', 'socialAuthentication')
    choices.managed.push('socialAuthentication')
    choices.policy.registration = 'open'
    choices.mail.destinations.emailVerification = 'account/verify'
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    manifest.dependencies['@adonisjs/ally'] = '6.3.2'
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest))
    await mkdir(join(root, 'node_modules/@adonisjs/ally'), { recursive: true })
    await writeFile(
      join(root, 'node_modules/@adonisjs/ally/package.json'),
      JSON.stringify({ name: '@adonisjs/ally', version: '6.3.2' })
    )
    const initial = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    await applySetup(root, initial)

    const ownedPaths = [
      'start/account_kit_routes.ts',
      'app/services/account_kit_guard.ts',
      'app/middleware/account_kit_access_middleware.ts',
      'app/middleware/account_kit_proof_headers_middleware.ts',
      'config/account_kit.ts',
      '.env.account-kit.example',
      'config/ally.ts',
    ]

    // 1. Valid marker with an older body → update.
    for (const path of ownedPaths) {
      const olderBody =
        path === '.env.account-kit.example'
          ? '# Older generated env example\nAPP_URL=\n'
          : '// Older generated template body\nexport const olderTemplate = true\n'
      await writeFile(join(root, path), stampOwnedFile(path, olderBody))
    }
    const fromOlder = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(fromOlder.diagnostics.some(({ severity }) => severity === 'error'))
    for (const path of ownedPaths) {
      assert.equal(
        fromOlder.changes.find((change) => change.path === path)?.action,
        'update',
        `${path} with valid marker and older body should update`
      )
    }
    await applySetup(root, fromOlder)

    // 2. Edited body with stale marker → conflict (and Ally reports an action instead of overwriting).
    const routesPath = 'start/account_kit_routes.ts'
    const currentRoutes = await readFile(join(root, routesPath), 'utf8')
    await writeFile(join(root, routesPath), `${currentRoutes}// owner edit\n`)
    const edited = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(edited.changes.find(({ path }) => path === routesPath)?.action, 'conflict')
    assert.include(
      edited.diagnostics.filter(({ severity }) => severity === 'error').map(({ field }) => field),
      routesPath
    )
    await writeFile(join(root, routesPath), currentRoutes)

    const allyPath = 'config/ally.ts'
    const currentAlly = await readFile(join(root, allyPath), 'utf8')
    const editedAllyContent = `${currentAlly}// owner edit\n`
    await writeFile(join(root, allyPath), editedAllyContent)
    const editedAlly = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(editedAlly.diagnostics.some(({ severity }) => severity === 'error'))
    assert.isUndefined(editedAlly.changes.find(({ path }) => path === allyPath))
    assert.include(
      editedAlly.diagnostics
        .filter(({ severity }) => severity === 'action')
        .map(({ field }) => field),
      allyPath
    )
    await applySetup(root, editedAlly)
    assert.equal(await readFile(join(root, allyPath), 'utf8'), editedAllyContent)
    await writeFile(join(root, allyPath), currentAlly)

    // A valid marker copied from another path does not match this path's digest → conflict.
    const guardContent = await readFile(join(root, 'app/services/account_kit_guard.ts'), 'utf8')
    await writeFile(join(root, routesPath), guardContent)
    const wrongPath = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.equal(wrongPath.changes.find(({ path }) => path === routesPath)?.action, 'conflict')
    await writeFile(join(root, routesPath), currentRoutes)

    // 3. Unmarked file equal to the current generator → update (adds marker without changing body).
    const unmarkedBodies = new Map<string, string>()
    for (const path of ownedPaths) {
      const current = await readFile(join(root, path), 'utf8')
      const body = stripOwnedFileMarker(path, current)
      assert.notEqual(body, current, `${path} should carry a marker after apply`)
      unmarkedBodies.set(path, body)
      await writeFile(join(root, path), body)
    }
    const fromUnmarked = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isFalse(fromUnmarked.diagnostics.some(({ severity }) => severity === 'error'))
    for (const path of ownedPaths) {
      const change = fromUnmarked.changes.find((item) => item.path === path)
      assert.equal(change?.action, 'update', `${path} unmarked current body should update`)
      assert.equal(stripOwnedFileMarker(path, change!.content), unmarkedBodies.get(path))
    }
    await applySetup(root, fromUnmarked)
    const settled = await planSetup(choices, await inspectSetup(root), {
      apply: true,
      timestamp: 1234,
    })
    assert.isTrue(settled.changes.every(({ action }) => action === 'unchanged'))
  })

  test('retiring a stamped guard without prior choices falls back to strategy in file content', async ({
    assert,
  }) => {
    const guardPath = 'app/services/account_kit_guard.ts'
    for (const strategy of ['access_tokens', 'session'] as const) {
      const { root, choices } = await fixture()
      const priorGuardChoices = structuredClone(choices)
      priorGuardChoices.authentication =
        strategy === 'access_tokens'
          ? {
              guard: 'api',
              strategy: 'access_tokens',
              applicationRouteRevocation: true,
              token: { revocation: true, lifetime: '30d', abilities: ['*'] },
            }
          : {
              guard: 'web',
              strategy: 'session',
              applicationRouteRevocation: true,
              session: {
                secureCookie: true,
                csrf: true,
                originChecked: true,
                persistentStore: true,
              },
            }
      await mkdir(join(root, 'app/services'), { recursive: true })
      await writeFile(
        join(root, guardPath),
        stampOwnedFile(guardPath, generateManagedGuardSource(priorGuardChoices))
      )
      choices.authentication = null
      choices.managed = []
      choices.policy.accessRestrictionHook = false
      const state = await inspectSetup(root)
      assert.isNull(state.existingChoices)
      assert.isNull(readRetainedSetupChoices(state))
      const plan = await planSetup(choices, state, {
        apply: true,
        timestamp: 1234,
        retirementMaintenanceWindow: true,
      })
      assert.isFalse(plan.diagnostics.some(({ severity }) => severity === 'error'))
      assert.include(
        plan.diagnostics.filter(({ severity }) => severity === 'action').map(({ field }) => field),
        guardPath
      )
      const change = plan.changes.find(({ path }) => path === guardPath)
      assert.equal(change?.action, 'update')
      assert.equal(change?.content, stampOwnedFile(guardPath, retiredManagedGuardSource(strategy)))
    }
  })

  test('readRetainedSetupChoices verifies owned markers on disabled routes', async ({ assert }) => {
    const { root, choices } = await fixture()
    const routesPath = 'start/account_kit_routes.ts'
    const disabledBody = generateDisabledRoutesSource(choices)
    const stampedDisabled = stampOwnedFile(routesPath, disabledBody)

    await mkdir(join(root, 'start'), { recursive: true })
    await writeFile(join(root, routesPath), stampedDisabled)
    assert.deepEqual(readRetainedSetupChoices(await inspectSetup(root)), choices)

    const staleDigest = stampedDisabled.replace(/sha256=[0-9a-f]{64}/, `sha256=${'0'.repeat(64)}`)
    assert.notEqual(staleDigest, stampedDisabled)
    await writeFile(join(root, routesPath), staleDigest)
    assert.isNull(readRetainedSetupChoices(await inspectSetup(root)))

    await writeFile(join(root, routesPath), `${stampedDisabled}// owner edit\n`)
    assert.isNull(readRetainedSetupChoices(await inspectSetup(root)))
  })
})
