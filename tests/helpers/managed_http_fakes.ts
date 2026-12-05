import type { HttpContext, Router } from '@adonisjs/core/http'
import { RequestFactory } from '@adonisjs/core/factories/http'
import { IncomingMessage } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Socket } from 'node:net'
import type { ManagedGuard } from '../../src/http/managed.ts'

/** A real AdonisJS request, including content negotiation, for response fixtures. */
export function requestWithHeaders(headers: Record<string, string> = {}) {
  const req = new IncomingMessage(new Socket())
  req.url = '/'
  req.method = 'GET'
  req.headers = headers
  return new RequestFactory().merge({ req }).create()
}

export function fakeManagedHttp() {
  const routes = new Map<string, (context: HttpContext) => Promise<unknown>>()
  type FixtureRoute = { methods: string[]; pattern: string; name: string; domain?: 'root' }
  const committed: FixtureRoute[] = []
  const pending: FixtureRoute[] = []
  let didCommit = false
  const router = {
    get commited() {
      return didCommit
    },
    toJSON: () => ({ root: committed }),
    route(path: string, methods: string[], handler: (context: HttpContext) => Promise<unknown>) {
      routes.set(`${methods[0]} ${path}`, handler)
      const definition = { methods, pattern: path, name: '' }
      pending.push(definition)
      return {
        as(name: string) {
          definition.name = name
          return this
        },
      }
    },
    register(route: FixtureRoute) {
      committed.push(route)
    },
    commit() {
      if (didCommit) return
      for (const route of pending) this.register({ ...route, domain: 'root' })
      didCommit = true
    },
  }
  function context(
    params: Record<string, string> = {},
    requestHeaders: Record<string, string> = {}
  ) {
    const request = requestWithHeaders(requestHeaders)
    const headers: Record<string, string> = {}
    const response = {
      header(name: string, value: string) {
        headers[name] = value
        return this
      },
      getHeader(name: string) {
        return headers[name]
      },
      vary(field: string) {
        const terms = headers.Vary ? headers.Vary.split(',').map((term) => term.trim()) : []
        if (!terms.some((term) => term.toLowerCase() === field.toLowerCase())) terms.push(field)
        headers.Vary = terms.join(', ')
        return this
      },
      status(status: number) {
        return { send: (body: unknown) => ({ status, body }) }
      },
      ok(body: unknown) {
        return { status: 200, body }
      },
      accepted(body: unknown) {
        return { status: 202, body }
      },
      created(body: unknown) {
        return { status: 201, body }
      },
      noContent() {
        return { status: 204 }
      },
      unprocessableEntity(body: unknown) {
        return { status: 422, body }
      },
    }
    return {
      params,
      request: {
        ip: () => '192.0.2.1',
        header: (name: string) => requestHeaders[name.toLowerCase()],
        accepts: request.accepts.bind(request),
        body: () => ({}),
        validateUsing: async () => ({
          token: 'proof',
          email: 'a@example.test',
          password: 'password123',
        }),
      },
      response,
      headers,
    } as unknown as HttpContext & { headers: Record<string, string> }
  }
  return { router: router as unknown as Router, routes, context, pending }
}

/** An in-memory stand-in for the request session: get, put and forget over a Map. */
export function sessionStore() {
  const values = new Map<string, unknown>()
  return {
    values,
    sessionId: randomUUID(),
    get: (key: string) => values.get(key),
    put: (key: string, value: unknown) => void values.set(key, value),
    forget: (key: string) => void values.delete(key),
  }
}

/** A guard whose adapter is never built: a signed-in session caller unless overridden. */
export function stubGuard<Credential = unknown>(
  overrides: Partial<ManagedGuard<Credential>> = {}
): ManagedGuard<Credential> {
  const strategy = overrides.strategy ?? 'session'
  return {
    strategy,
    name: strategy === 'session' ? 'web' : 'api',
    forRequest: () => ({}) as never,
    current: async () => ({ userId: 1, revision: null }),
    ...(strategy === 'access_tokens'
      ? { credentialForRevocation: async () => undefined as never }
      : {}),
    ...overrides,
  }
}

/**
 * A stand-in for `@adonisjs/auth`'s Authenticator: `use(name).authenticate()` resolves `user` and
 * counts lookups, `authenticateUsing` records the marked guards, and `user` answers only once a
 * guard was marked, as the real one does.
 */
export function fakeAuthenticator<User extends object>(user: User) {
  const auth = {
    lookups: 0,
    marked: undefined as string[] | undefined,
    use: (_name: string) => ({
      authenticate: async () => {
        auth.lookups++
        return user
      },
    }),
    authenticateUsing: async (guards: string[]) => {
      auth.marked = guards
      return user
    },
    get user(): User | undefined {
      return auth.marked ? user : undefined
    },
  }
  return auth
}
