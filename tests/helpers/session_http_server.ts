import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import AuthProvider from '@adonisjs/auth/auth_provider'
import { defineConfig as defineAuthConfig } from '@adonisjs/auth'
import type { SessionUserProviderContract } from '@adonisjs/auth/types/session'
import { configProvider } from '@adonisjs/core'
import { CookieClient } from '@adonisjs/core/http'
import type { Router } from '@adonisjs/core/http'
import { defineConfig as defineSessionConfig } from '@adonisjs/session'
import type { ResolvedSessionConfig, SessionData } from '@adonisjs/session/types'
import SessionProvider from '@adonisjs/session/session_provider'
import { accountKitSessionGuard } from '../../src/auth/session_guard.ts'
import { protectManagedSessionConfig } from '../../src/http/session_store_protection.ts'
import type { TestApp } from './app.ts'

/**
 * Serves `kit.app` over HTTP with the session and auth middleware, a protected memory session
 * store and `accountKitSessionGuard` over `provider` as the `web` guard.
 */
export async function serveSessionApp(
  kit: TestApp,
  provider: SessionUserProviderContract<unknown>,
  routes: (router: Router) => void
) {
  const { app } = kit
  const memorySession = defineSessionConfig({ store: 'memory', stores: {} })
  const memoryConfig = (await configProvider.resolve<ResolvedSessionConfig>(app, memorySession))!
  const memoryStore = memoryConfig.stores.memory(null as never, memoryConfig)
  app.config.set(
    'session',
    protectManagedSessionConfig(memorySession, {
      verifyStore: (store) => Object.getPrototypeOf(store) === Object.getPrototypeOf(memoryStore),
    })
  )
  app.config.set(
    'auth',
    defineAuthConfig({ default: 'web', guards: { web: accountKitSessionGuard({ provider }) } })
  )
  new SessionProvider(app).register()
  new AuthProvider(app).register()

  const server = await app.container.make('server')
  // Specifiers in variables keep the middleware's `HttpContext` augmentations out of the
  // type program; specs type `ctx.session` and `ctx.auth` themselves.
  const middleware = [
    '@adonisjs/session/session_middleware',
    '@adonisjs/auth/initialize_auth_middleware',
  ]
  server.use(middleware.map((specifier) => () => import(specifier)))
  routes(await app.container.make('router'))
  await server.boot()
  const listener = createServer(server.handle.bind(server))
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))

  const sessionConfig = (await configProvider.resolve<ResolvedSessionConfig>(
    app,
    app.config.get('session')
  ))!
  const cookies = new CookieClient((await app.container.make('encryption')) as never)
  return {
    baseUrl: `http://127.0.0.1:${(listener.address() as AddressInfo).port}`,
    /** Stores `data` as a new session and returns its signed cookie and a reader for it. */
    session(data: SessionData) {
      const sessionId = randomUUID()
      const store = sessionConfig.stores[sessionConfig.store](null as never, sessionConfig)
      store.write(sessionId, data)
      return {
        name: sessionConfig.cookieName,
        value: cookies.sign(sessionConfig.cookieName, sessionId)!,
        read: () => store.read(sessionId),
      }
    },
    close: () => new Promise<void>((resolve) => listener.close(() => resolve())),
  }
}
