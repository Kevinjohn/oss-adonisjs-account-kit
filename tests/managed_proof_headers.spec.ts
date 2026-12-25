import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript'
import ManagedProofHeadersMiddleware from '../src/http/managed_proof_headers_middleware.ts'
import { test } from '@japa/runner'
import { ManagedRoutes } from '../src/http/route_registration.ts'
import { HttpContextFactory, RouterFactory } from '@adonisjs/core/factories/http'

const execFileAsync = promisify(execFile)
const repoRoot = fileURLToPath(new URL('../', import.meta.url))

async function collectStaticImportGraph(entryFile: string): Promise<{
  files: Set<string>
  packages: Set<string>
}> {
  const files = new Set<string>()
  const packages = new Set<string>()
  const queue = [resolve(entryFile)]

  while (queue.length > 0) {
    const current = queue.pop()!
    if (files.has(current)) continue
    files.add(current)

    const sourceText = await readFile(current, 'utf8')
    const sourceFile = ts.createSourceFile(current, sourceText, ts.ScriptTarget.Latest, true)

    for (const statement of sourceFile.statements) {
      let specifier: string | undefined
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const clause = statement.importClause
        const isTypeOnly =
          clause?.isTypeOnly ||
          (clause &&
            !clause.name &&
            clause.namedBindings &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly))
        if (!isTypeOnly) specifier = statement.moduleSpecifier.text
      } else if (
        ts.isExportDeclaration(statement) &&
        !statement.isTypeOnly &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const isTypeOnly =
          statement.exportClause &&
          ts.isNamedExports(statement.exportClause) &&
          statement.exportClause.elements.length > 0 &&
          statement.exportClause.elements.every((element) => element.isTypeOnly)
        if (!isTypeOnly) specifier = statement.moduleSpecifier.text
      }

      if (!specifier) continue
      if (specifier.startsWith('.')) {
        const resolvedPath = resolve(dirname(current), specifier)
        queue.push(resolvedPath)
      } else {
        packages.add(specifier)
      }
    }
  }

  return { files, packages }
}

test.group('early managed proof headers', () => {
  test('finds registered proof routes through the request container without a selection', async ({
    assert,
  }) => {
    const router = new RouterFactory().create()
    const middleware = router.named({
      proof: () => import('../src/http/managed_proof_headers_middleware.ts'),
    })
    const managedRoutes = new ManagedRoutes()
    managedRoutes.register(router, {
      prefix: '/account',
      guard: {
        strategy: 'session',
        name: 'web',
        forRequest: () => {
          throw new Error('unexpected guard call')
        },
        current: async () => {
          throw new Error('unexpected authentication')
        },
      },
      kit: async () => {
        throw new Error('unexpected service resolution')
      },
      enabled: ['passwordReset', 'emailVerification'],
      except: ['auth.passwordReset.inspect'],
    })

    for (const [method, url, protect] of [
      ['POST', '/account/auth/password-reset/complete?ignored=true', true],
      ['POST', '/account/auth/password-reset/inspect', false],
      ['GET', '/account/auth/password-reset/inspect', false],
      ['POST', '/account/auth/email-verification/inspect', true],
      ['POST', '/account/auth/login', false],
    ] as const) {
      const context = new HttpContextFactory().merge({ method, url }).create()
      context.containerResolver.bindValue('router', router)
      context.containerResolver.bindValue('account_kit.managed_routes', managedRoutes)
      await assert.rejects(
        () =>
          middleware.proof().handle(context.containerResolver, context, async () => {
            throw new Error('body parser rejected request')
          }),
        /body parser rejected request/
      )
      assert.equal(context.response.getHeader('Cache-Control'), protect ? 'no-store' : undefined)
      assert.equal(
        context.response.getHeader('Referrer-Policy'),
        protect ? 'no-referrer' : undefined
      )
    }
  })

  test('protects every selected proof URL even when later middleware rejects the request', async ({
    assert,
  }) => {
    const early = new ManagedProofHeadersMiddleware({
      prefix: '/api/v1',
      strategy: 'session',
      enabled: ['passwordReset', 'emailVerification', 'emailPasswordManagement', 'invitations'],
    })
    for (const path of [
      '/api/v1/auth/password-reset/inspect',
      '/api/v1/auth/password-reset/complete',
      '/api/v1/auth/email-verification/inspect',
      '/api/v1/auth/email-verification/complete',
      '/api/v1/auth/email-change/inspect',
      '/api/v1/auth/email-change/complete',
      '/api/v1/auth/invitations/inspect',
      '/api/v1/auth/invitations/accept',
    ]) {
      const headers: Record<string, string> = {}
      const context = {
        request: { method: () => 'POST', url: () => path },
        response: { header: (name: string, value: string) => (headers[name] = value) },
      } as never
      const rejection = new Error('parser or Shield rejected request')
      const caught = await early
        .handle(context, async () => {
          throw rejection
        })
        .then(
          () => undefined,
          (error: unknown) => error
        )
      assert.strictEqual(caught, rejection)
      assert.deepEqual(headers, {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      })
    }
  })

  test('does not claim excluded or unrelated routes', async ({ assert }) => {
    const early = new ManagedProofHeadersMiddleware({
      prefix: '/api/v1',
      strategy: 'session',
      enabled: ['passwordReset'],
      except: ['auth.passwordReset.inspect'],
    })
    for (const [method, path, expected] of [
      ['POST', '/api/v1/auth/password-reset/inspect', false],
      ['POST', '/api/v1/auth/password-reset/complete', true],
      ['POST', '/api/v1/auth/login', false],
    ] as const) {
      const headers: Record<string, string> = {}
      await early.handle(
        {
          request: { method: () => method, url: () => path },
          response: { header: (name: string, value: string) => (headers[name] = value) },
        } as never,
        async () => undefined
      )
      assert.equal(headers['Cache-Control'] === 'no-store', expected)
    }
  })

  test('token callback and exchange keep proof headers on early rejection and respect exclusions', async ({
    assert,
  }) => {
    const early = new ManagedProofHeadersMiddleware({
      prefix: '/api/v1',
      strategy: 'access_tokens',
      enabled: ['socialAuthentication'],
      except: ['auth.oauth.redirect'],
    })
    for (const [method, path, protectedRoute] of [
      ['POST', '/api/v1/auth/oauth/google/callback', true],
      ['POST', '/api/v1/auth/oauth/token', true],
      ['POST', '/api/v1/auth/oauth/google/redirect', false],
      ['GET', '/api/v1/auth/oauth/google/callback', true],
      ['HEAD', '/api/v1/auth/oauth/google/callback', true],
      ['HEAD', '/api/v1/auth/oauth/token', false],
    ] as const) {
      const headers: Record<string, string> = {}
      const rejection = new Error('parser or CSRF rejected request')
      const caught = await early
        .handle(
          {
            request: { method: () => method, url: () => path },
            response: { header: (name: string, value: string) => (headers[name] = value) },
          } as never,
          async () => {
            throw rejection
          }
        )
        .then(
          () => undefined,
          (error: unknown) => error
        )
      assert.strictEqual(caught, rejection)
      assert.deepEqual(
        headers,
        protectedRoute
          ? {
              'Cache-Control': 'no-store',
              'Referrer-Policy': 'no-referrer',
            }
          : {}
      )
    }
  })

  test('keeps validators and VineJS out of the middleware and route registration import graphs', async ({
    assert,
  }) => {
    const validatorsPath = resolve(repoRoot, 'src/http/validators.ts')
    for (const entry of [
      resolve(repoRoot, 'src/http/managed_proof_headers_middleware.ts'),
      resolve(repoRoot, 'src/http/route_registration.ts'),
    ]) {
      const graph = await collectStaticImportGraph(entry)
      assert.isFalse(
        graph.files.has(validatorsPath),
        `${entry} should not statically reach src/http/validators.ts`
      )
      for (const pkg of graph.packages) {
        assert.isFalse(
          pkg === '@vinejs/vine' || pkg.startsWith('@vinejs/vine/'),
          `${entry} should not statically import ${pkg}`
        )
      }
    }
  })

  test('serves an ordinary request through the default middleware when VineJS is absent', async ({
    assert,
  }) => {
    const script = `
      import module from 'node:module'
      module.registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === '@vinejs/vine' || specifier.startsWith('@vinejs/vine/')) {
            const error = new Error("Cannot find package '@vinejs/vine'")
            error.code = 'ERR_MODULE_NOT_FOUND'
            throw error
          }
          return nextResolve(specifier, context)
        },
      })

      const { IgnitorFactory } = await import('@adonisjs/core/factories')
      const { HttpContextFactory, RouterFactory } = await import('@adonisjs/core/factories/http')
      const { default: ManagedProofHeadersMiddleware } = await import('./src/http/managed_proof_headers_middleware.ts')

      const ignitor = new IgnitorFactory().withCoreProviders().withCoreConfig().merge({
        rcFileContents: {
          providers: [() => import('./providers/account_kit_provider.ts')],
        },
      }).create(new URL('./', import.meta.url))
      const app = ignitor.createApp('web')
      try {
        await app.init()
        await app.boot()

        const router = new RouterFactory().create()
        const context = new HttpContextFactory().merge({ method: 'GET', url: '/health' }).create()
        const resolver = app.container.createResolver()
        resolver.bindValue('router', router)
        context.containerResolver = resolver

        const middleware = new ManagedProofHeadersMiddleware()
        const result = await middleware.handle(context, async () => 'ok')
        if (result !== 'ok') throw new Error('Expected next() result')
        if (context.response.getHeader('Cache-Control') !== undefined) {
          throw new Error('Unexpected Cache-Control header on ordinary route')
        }
        console.log('SERVED_WITHOUT_VINE')
      } finally {
        await ignitor.terminate()
      }
    `

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import=@poppinss/ts-exec', '--input-type=module', '-e', script],
      { cwd: repoRoot }
    )
    assert.include(stdout, 'SERVED_WITHOUT_VINE')
  }).timeout(30_000)
})
