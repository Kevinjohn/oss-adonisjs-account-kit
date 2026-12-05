import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { Router } from '@adonisjs/core/http'
import { defineConfig as defineSessionConfig } from '@adonisjs/session'
import ManagedOpenApi from '../commands/openapi.ts'
import * as commandLoader from '../commands/main.ts'
import { defineConfig, type AccountKit } from '../src/account_kit.ts'
import { AccountKitConfigResolution } from '../src/config_resolution.ts'
import { aceKernel } from './helpers/ace_kernel.ts'
import { useTestApp, type TestApp } from './helpers/app.ts'
import { fakeManagedHttp } from './helpers/managed_http_fakes.ts'
import { makeConfig, makeUsersAdapter } from './helpers/fakes.ts'
import { documentErrors } from './helpers/openapi.ts'

function kernelFor(kit: TestApp, router: Router) {
  // `router` is an alias of the Router class, so the class binding is swapped.
  kit.app.container.swap(Router, () => router)
  return aceKernel(kit, [ManagedOpenApi])
}

async function mounted(kit: TestApp, options: { representAccount?: boolean } = {}) {
  const { router } = fakeManagedHttp()
  const managedRoutes = await kit.app.container.make('account_kit.managed_routes')
  managedRoutes.register(router, {
    prefix: '/api/v1',
    kit: async () => ({}) as AccountKit,
    guard: {
      strategy: 'session',
      name: 'web',
      forRequest: () => ({}) as never,
      current: async () => ({ userId: 1, revision: null }),
    },
    enabled: ['authentication', 'passwordReset'],
    extensions: options.representAccount ? { representAccount: () => ({}) } : {},
  })
  return router
}

test.group('account-kit:openapi', (group) => {
  const kit = useTestApp(group, { accountKitProvider: 'source' })
  group.each.teardown(() => kit.app.container.restore(Router))

  test('prints a valid document for the registered routes to stdout', async ({ assert }) => {
    const router = await mounted(kit)
    let commits = 0
    const commit = router.commit.bind(router)
    router.commit = () => {
      commits++
      commit()
    }
    kit.app.config.set(
      'session',
      defineSessionConfig({ cookieName: 'app-session', store: 'memory', stores: {} })
    )
    const { kernel, logs } = kernelFor(kit, router)
    const command = await kernel.exec('account-kit:openapi', [
      '--title=Accounts',
      '--api-version=4.2.0',
    ])
    assert.equal(command.exitCode ?? 0, 0)
    assert.equal(commits, 1)
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stdout')
    const document = JSON.parse(logs()[0].message)
    assert.deepEqual(documentErrors(document), [])
    assert.deepEqual(document.info, { title: 'Accounts', version: '4.2.0' })
    assert.equal(document.components.securitySchemes.sessionCookie.name, 'app-session')
    assert.property(document.paths, '/api/v1/auth/password-reset')
    assert.notProperty(document.paths, '/api/v1/auth/signup')
  })

  test('defaults the title and version to the host package.json', async ({ assert }) => {
    const { kernel, logs } = kernelFor(kit, await mounted(kit))
    await kernel.exec('account-kit:openapi', [])
    const host = JSON.parse(
      await readFile(kit.app.makePath('package.json'), 'utf8').catch(() => '{}')
    )
    const document = JSON.parse(logs()[0].message)
    assert.deepEqual(document.info, {
      title: host.name ?? 'Account API',
      version: host.version ?? '0.0.0',
    })
  })

  test('writes the document to --output', async ({ assert, cleanup }) => {
    const directory = await mkdtemp(join(tmpdir(), 'account-kit-openapi-'))
    cleanup(() => rm(directory, { recursive: true, force: true }))
    const target = join(directory, 'openapi.json')
    const { kernel, logs } = kernelFor(kit, await mounted(kit))
    const command = await kernel.exec('account-kit:openapi', [`--output=${target}`])
    assert.equal(command.exitCode ?? 0, 0)
    const document = JSON.parse(await readFile(target, 'utf8'))
    assert.equal(document.openapi, '3.1.0')
    assert.include(logs()[0].message, target)
  })

  test('reports a router commit failure once and preserves its cause', async ({ assert }) => {
    const router = await mounted(kit)
    const cause = new Error('private route hook detail')
    router.commit = () => {
      throw cause
    }
    const { kernel, logs } = kernelFor(kit, router)
    const command = await kernel.exec('account-kit:openapi', [])
    assert.equal(command.exitCode, 1)
    assert.strictEqual(command.error?.cause, cause)
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(logs()[0].message, 'Cannot commit application routes for OpenAPI')
    assert.notInclude(logs()[0].message, cause.message)
  })

  test('reports an unwritable output path once instead of printing success', async ({
    assert,
    cleanup,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), 'account-kit-openapi-'))
    cleanup(() => rm(directory, { recursive: true, force: true }))
    const target = join(directory, 'missing', 'openapi.json')
    const { kernel, logs } = kernelFor(kit, await mounted(kit))
    const command = await kernel.exec('account-kit:openapi', [`--output=${target}`])
    assert.equal(command.exitCode, 1)
    assert.equal(command.error?.cause?.code, 'ENOENT')
    assert.lengthOf(logs(), 1)
    assert.equal(logs()[0].stream, 'stderr')
    assert.include(logs()[0].message, `Cannot write OpenAPI document to ${target}`)
  })

  test('distinguishes a missing host manifest from malformed metadata', async ({
    assert,
    cleanup,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), 'account-kit-openapi-'))
    const manifest = join(directory, 'package.json')
    const makePath = kit.app.makePath
    kit.app.makePath = (...parts) =>
      parts.length === 1 && parts[0] === 'package.json'
        ? manifest
        : makePath.call(kit.app, ...parts)
    cleanup(async () => {
      kit.app.makePath = makePath
      await rm(directory, { recursive: true, force: true })
    })
    const { kernel, logs } = kernelFor(kit, await mounted(kit))
    const missing = await kernel.exec('account-kit:openapi', [])
    assert.equal(missing.exitCode, 0)
    assert.deepEqual(JSON.parse(logs()[0].message).info, { title: 'Account API', version: '0.0.0' })

    for (const contents of ['{ invalid JSON', '[]', '{"name":42}']) {
      await writeFile(manifest, contents)
      const before = logs().length
      const malformed = await kernel.exec('account-kit:openapi', [])
      assert.equal(malformed.exitCode, 1, contents)
      assert.lengthOf(logs(), before + 1)
      assert.equal(logs()[before].stream, 'stderr')
      assert.include(logs()[before].message, 'Invalid package.json for OpenAPI metadata')
    }
  })

  test('fails clearly without managed routes or without a needed schema', async ({ assert }) => {
    const empty = kernelFor(kit, fakeManagedHttp().router)
    const missing = await empty.kernel.exec('account-kit:openapi', [])
    assert.equal(missing.exitCode, 1)
    assert.equal(empty.logs()[0].stream, 'stderr')
    assert.include(empty.logs()[0].message, 'No Account Kit managed routes are registered')

    const represented = kernelFor(kit, await mounted(kit, { representAccount: true }))
    const failed = await represented.kernel.exec('account-kit:openapi', [])
    assert.equal(failed.exitCode, 1)
    assert.include(represented.logs()[0].message, 'openapi.accountSchema')
  })

  test('reads routes registered on the application router', async ({ assert }) => {
    const router = await kit.app.container.make('router')
    router.get('/health', () => 'ok')
    const managedRoutes = await kit.app.container.make('account_kit.managed_routes')
    managedRoutes.register(router, {
      prefix: '/accounts',
      kit: async () => ({}) as AccountKit,
      guard: {
        strategy: 'access_tokens',
        name: 'api',
        forRequest: () => ({}) as never,
        current: async () => ({ userId: 1, tokenId: 1 }),
        publicCredential: () => 'opaque',
      },
      enabled: ['passwordReset'],
    })
    const { kernel, logs } = aceKernel(kit, [ManagedOpenApi])
    await kernel.exec('account-kit:openapi', [])
    assert.isTrue(router.commited)
    const document = JSON.parse(logs()[0].message)
    assert.deepEqual(Object.keys(document.paths), [
      '/accounts/auth/password-reset',
      '/accounts/auth/password-reset/inspect',
      '/accounts/auth/password-reset/complete',
    ])
    assert.deepEqual(Object.keys(document.components.securitySchemes), ['bearerToken'])
  })

  test('the package command loader lists the command', async ({ assert }) => {
    const metadata = await commandLoader.getMetaData()
    const names = metadata.map((item) => item.commandName)
    assert.include(names, 'account-kit:openapi')
  })

  test('passes emailVerification.completionMode from account_kit config to generateManagedOpenApi', async ({
    assert,
  }) => {
    const { router } = fakeManagedHttp()
    const managedRoutes = await kit.app.container.make('account_kit.managed_routes')
    managedRoutes.register(router, {
      prefix: '/api/v1',
      kit: async () => ({}) as AccountKit,
      guard: {
        strategy: 'session',
        name: 'web',
        forRequest: () => ({}) as never,
        current: async () => ({ userId: 1, revision: null }),
      },
      enabled: ['emailVerification'],
    })
    const previousConfig = kit.app.config.get('account_kit', undefined)
    kit.app.config.set(
      'account_kit',
      defineConfig(
        makeConfig({
          users: makeUsersAdapter(kit.db, kit.hash),
          emailVerification: { completionMode: 'confirm-only' },
        })
      )
    )
    const resolution = await kit.app.container.make(AccountKitConfigResolution)
    const resolve = resolution.resolve.bind(resolution)
    let resolutions = 0
    resolution.resolve = (app) => {
      resolutions++
      return resolve(app)
    }
    try {
      const { kernel, logs } = kernelFor(kit, router)
      const command = await kernel.exec('account-kit:openapi', [])
      assert.equal(command.exitCode ?? 0, 0)
      assert.equal(resolutions, 1)
      const document = JSON.parse(logs()[0].message)
      assert.deepEqual(documentErrors(document), [])
      const complete = document.paths['/api/v1/auth/email-verification/complete'].post
      assert.equal(complete.summary, 'Verify the email address')
      assert.deepEqual(complete.requestBody.content['application/json'].schema.required, ['token'])
      assert.notProperty(
        complete.requestBody.content['application/json'].schema.properties,
        'password'
      )
      assert.notProperty(complete.responses, '503')
    } finally {
      resolution.resolve = resolve
      kit.app.config.set('account_kit', previousConfig)
    }
  })
})
