import type { HttpContext, Router } from '@adonisjs/core/http'
import { applyMappedHeaders, mapManagedErrorResponse } from './responses.ts'
import { reportCommittedFailure, getRequestTranslator } from './response_helpers.ts'
import {
  answersCommittedFailure,
  assertManagedRouteCollisions,
  planManagedRoutes,
  type ManagedRoute,
} from './routes.ts'
import { assertManagedRoutesOptions } from './managed_options.ts'
import type { ManagedExtensions, ManagedRoutesOptions } from './managed_types.ts'
import type { ManagedRouteRegistration as ManagedRouteRecord } from './openapi_types.ts'
import { executeManagedRequest } from './managed_execution.ts'

export type {
  ManagedExtensions,
  ManagedGuard,
  ManagedHandler,
  ManagedRequest,
  ManagedRoutesOptions,
} from './managed_types.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'

type NativeRoute = ReturnType<Router['toJSON']>[string][number]

function routeEntries(route: NativeRoute) {
  return route.methods.map((method) => ({
    method,
    path: route.pattern,
    name: route.name,
    tokens: route.tokens,
    matchers: route.matchers,
  }))
}

/**
 * A shallow copy of a plain object record, as a new writable object. A class instance is kept as it
 * is: copying it would drop its private fields.
 */
function copyRecord<Value>(value: Value): Value {
  if (!value || typeof value !== 'object') return value
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return value
  return { ...value }
}

/**
 * The options dispatch reads, copied at registration: a later change to the caller's options,
 * extensions or plain extension records does not reach the mounted routes. The caller's own
 * objects are never written to.
 */
function snapshotOptions<Credential>(
  options: ManagedRoutesOptions<Credential>
): ManagedRoutesOptions<Credential> {
  let extensions = options.extensions
  const copied = copyRecord(extensions)
  if (copied && copied !== extensions) {
    for (const key of Object.keys(copied) as (keyof ManagedExtensions)[])
      Object.assign(copied, { [key]: copyRecord(copied[key]) })
    const social = copied.social
    if (social && social !== extensions?.social)
      social.providers = Object.freeze([...social.providers])
    extensions = Object.freeze(copied)
  }
  return Object.freeze({
    ...options,
    enabled: Object.freeze([...options.enabled]),
    ...(options.except ? { except: Object.freeze([...options.except]) } : {}),
    ...(extensions ? { extensions } : {}),
  })
}

/** Mount one selected managed route group on the router; `ManagedRoutes.register` records it. */
export function mountManagedRoutes<Credential>(
  router: Router,
  callerOptions: ManagedRoutesOptions<Credential>,
  alreadyRegistered: boolean
): { routes: readonly ManagedRoute[]; registration: ManagedRouteRecord } {
  const options = snapshotOptions(callerOptions)
  const routes = new ManagedRouteRegistration(router, options, alreadyRegistered)
  return {
    routes,
    registration: {
      routes: routes.mounted,
      strategy: options.guard.strategy,
      prefix: options.prefix,
      socialProviders: options.enabled.includes('socialAuthentication')
        ? (options.extensions?.social?.providers ?? [])
        : [],
      replaced: {
        registration: Boolean(options.extensions?.registration?.validate),
        invitationAcceptance: Boolean(options.extensions?.invitationAcceptance),
        profile: Boolean(options.extensions?.profile),
        representAccount: Boolean(options.extensions?.representAccount),
      },
      ...(options.extensions?.registration?.hideAccountExistence === true
        ? { signupHidesAccountExistence: true }
        : {}),
      openapi: options.openapi,
    },
  }
}

class ManagedRouteRegistration<Credential> extends Array<ManagedRoute> {
  #options: ManagedRoutesOptions<Credential>
  #methodsEnabled: boolean
  #mounted: readonly ManagedRoute[]

  // Array methods such as map and slice return ordinary arrays of their results.
  static get [Symbol.species]() {
    return Array
  }

  constructor(
    router: Router,
    options: ManagedRoutesOptions<Credential>,
    alreadyRegistered: boolean
  ) {
    if (router.commited)
      throw new InvalidArgumentsException(
        'Managed routes must be registered before the router commits'
      )
    assertManagedRoutesOptions(options)
    const existing = (router.toJSON().root ?? []).flatMap(routeEntries)
    const routes = planManagedRoutes(
      {
        prefix: options.prefix,
        strategy: options.guard.strategy,
        enabled: options.enabled,
        except: options.except,
      },
      existing,
      alreadyRegistered
    )
    super(...routes)

    this.#options = options
    this.#mounted = Object.freeze(routes.map((route) => Object.freeze({ ...route })))
    this.#methodsEnabled = this.#mounted.some(({ name }) => name === 'auth.methods')
    for (const route of this.#mounted) {
      router
        .route(route.path, [route.method], (context) => this.#dispatch(route, context))
        .as(`accountKit.${route.name}`)
    }
    // AdonisJS compiles groups and resources before calling its registration hook.
    // Reject the conflicting definition before the router marks its queue committed.
    const native = router as unknown as { register(route: NativeRoute): void }
    const register = native.register
    const commit = router.commit
    let collision: unknown
    router.commit = function (this: Router, ...args: Parameters<Router['commit']>) {
      if (collision) throw collision
      return commit.apply(this, args)
    }
    const registeredRoutes = this.#mounted
    native.register = function (route) {
      if (route.domain === 'root') {
        try {
          assertManagedRouteCollisions(registeredRoutes, routeEntries(route))
        } catch (error) {
          collision = error
          throw error
        }
      }
      register.call(this, route)
    }
  }

  /** Frozen copies of the returned descriptors: what dispatch, collision checks and OpenAPI read. */
  get mounted(): readonly ManagedRoute[] {
    return this.#mounted
  }

  /** @throws {AggregateError} If work and its transaction or credential cleanup both fail, or multiple cleanup steps fail. */
  async #dispatch(route: ManagedRoute, context: HttpContext) {
    try {
      // Loaded on first managed dispatch so resolving `account_kit.managed_routes` never pulls in VineJS.
      const { managedHandlers } = await import('./managed_handlers.js')
      return await executeManagedRequest({
        route,
        context,
        options: this.#options,
        methodsEnabled: this.#methodsEnabled,
        handlers: managedHandlers,
      })
    } catch (error) {
      if (answersCommittedFailure(route) && reportCommittedFailure(context, route.name, error))
        return context.response.accepted({ committed: true })
      const mapped = mapManagedErrorResponse(error, {
        request: context.request,
        message: this.#options.extensions?.message,
        i18n: getRequestTranslator(context),
        proof: route.proofKind,
      })
      if (!mapped) throw error
      // The client gets the masked envelope, so the operator's only record is this log entry.
      // Committed failures were reported above; the error carries no request body or token.
      if (mapped.status >= 500)
        context.logger?.error(
          { err: error, operation: route.name },
          'Managed account operation failed'
        )
      applyMappedHeaders(context, mapped)
      return context.response.status(mapped.status).send(mapped.body)
    }
  }
}
