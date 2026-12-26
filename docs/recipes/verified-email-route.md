<a id="require-verified-email-on-an-application-route"></a>

# Require an active account on an application route

Add the Account Kit active-account gate to an existing protected API route while keeping AdonisJS
Auth responsible for establishing the caller's identity. This recipe uses the API starter's opaque
`api` access-token guard; a session app must also pass its stored credential revision as shown in
[Browser login with sessions](sessions.md).

## Starting point and files

Start with an AdonisJS 7 API app that already has Account Kit's Lucid user adapter, email
verification enabled, and an `api` guard backed by `auth_access_tokens`. The user table must have
the package's verification and credential-revision columns. Add or reuse these files:

- `app/services/account_input.ts` to derive the signed-in user and token identifier from Auth.
- `app/middleware/active_account_middleware.ts` to call `requireActive`.
- `start/kernel.ts` to register the named middleware.
- `start/routes.ts` to place the check after the native `auth` middleware.

For a stateless API app, keep only the API guard in `config/auth.ts`. The official API starter
includes optional Session support; remove it from this app with `pnpm remove @adonisjs/session`,
remove the Session command and provider from `adonisrc.ts`, remove its middleware from
`start/kernel.ts`, and delete `config/session.ts` and `SESSION_DRIVER` from `.env` and
`start/env.ts`. Remove `sessionApiClient` from `tests/bootstrap.ts` if the app has that test plugin.
Keep body parsing before Auth initialisation in the router stack, and apply `auth()` before
`activeAccount()` on the route. These changes leave the helper and route independent of Session.

This recipe's helper and middleware have no session dependency. In an API app, `accountInput` reads
only the selected `api` access-token guard:

```ts
// app/services/account_input.ts
import type { HttpContext } from '@adonisjs/core/http'

export function accountInput(ctx: HttpContext) {
  const user = ctx.auth.use('api').getUserOrFail()
  return { userId: user.id, tokenId: user.currentAccessToken?.identifier?.toString() }
}
```

The active-account middleware uses that input. Keep AdonisJS Auth initialisation in the
router stack as in the API app.

## Add the gate after authentication

The middleware reads identity only from the selected AdonisJS guard and passes the opaque token
identifier to Account Kit. Never accept either value from a request body, query or route parameter.

```ts
// app/middleware/active_account_middleware.ts
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import accountKit from '@kevinjohn/adonisjs-account-kit/services/main'
import { accountInput } from '#services/account_input'

export default class ActiveAccountMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    await accountKit.authentication.requireActive(accountInput(ctx))
    return next()
  }
}
```

```ts
// start/kernel.ts
import router from '@adonisjs/core/services/router'

export const middleware = router.named({
  auth: () => import('#middleware/auth_middleware'),
  activeAccount: () => import('#middleware/active_account_middleware'),
})
```

The `auth_middleware` must authenticate the API guard, for example with
`ctx.auth.authenticateUsing(['api'])`. Apply the gates in this order:

```ts
import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'

router
  .get('/api/v1/reports', [ReportsController, 'index'])
  .use(middleware.auth())
  .use(middleware.activeAccount())
```

`auth()` first rejects or redirects a signed-out caller according to the application's guard
configuration. `requireActive` checks the current credential and the application's `canAccess`
policy. It returns 403 `E_ACCOUNT_KIT_UNVERIFIED_EMAIL` for an unclaimed account, whose pending
address matches its sign-in address. A permitted active account reaches the handler, including
an account with an unconfirmed sign-in address or a pending change to a different address.

Use `auth()` and `accountKit.authentication.current(...)` on a limited dashboard that an unclaimed
account can access. If the route requires a confirmed address, check the application's stored
verification state as part of its policy.

<a id="verify-all-three-states"></a>

## Verify the route’s account states

Exercise the same route as a guest and with a native guard credential for each account state.

| Caller                         | Account state                                    | Expected result                                           |
| ------------------------------ | ------------------------------------------------ | --------------------------------------------------------- |
| Guest                          | No authenticated credential                      | The native guard's guest response, 401 in the API example |
| Unclaimed                      | Pending address matches the sign-in address      | 403 `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`                      |
| Active, unconfirmed            | No pending address or verification timestamp     | 200                                                       |
| Active, confirmed              | Verification timestamp and no pending address    | 200                                                       |
| Active, pending address change | Pending address differs from the sign-in address | 200                                                       |

Also confirm that a revoked token receives 401. The reference API's
[reports-route test](../../examples/api/tests/functional/active_account_route.spec.ts) covers these
outcomes. Its [session race tests](../../examples/api/tests/functional/session_guard_races.spec.ts)
cover session revocation.

### Historical Session-free check

The disposable acceptance app was scaffolded with
`pnpm create adonisjs@3.4.0 /private/tmp/recipe-api-sessionfree --kit=api --pkg=pnpm` from the
official `adonisjs/starter-kits` API starter (revision
`46d235932e3eb6472a16b740fa0b47b5f69fc6fc`). It used Node `v24.21.0`, pnpm `11.23.0`, AdonisJS
Core `7.6.0`, Auth `10.1.0`, Lucid `22.4.2`, Vine `4.4.0`, SQLite `better-sqlite3` `13.0.3`, and
Account Kit `0.0.0` from a local package archive built at source revision
`d97d95d165fd5a2b8fac58262e92dba67db07d0d`. Setup used
`pnpm add <local-archive>`, `node ace add @adonisjs/limiter` with the database store,
`node ace add @kevinjohn/adonisjs-account-kit` (historical check recorded 21 October 2026),
`pnpm remove @adonisjs/session`, and
`node ace migration:run`. The generated account configuration selected the `api` token guard and
verification capability. The app manifest, `adonisrc.ts`, `config/auth.ts`, `start/kernel.ts`,
`config/session.ts`, `.env`, and test bootstrap had no direct Session dependency or active Session
guard, provider, middleware, configuration, environment variable, or test plugin. The archive used for this check
had SHA-256 `008f3a3ad34797969d71465bfe0618be6c2cf2b222aa0d0ebe632a2b56782573`.

The disposable app copied the recipe’s then-current helper and middleware, registered `verifiedAccount()` in
`start/kernel.ts`, and mounted a protected `GET /api/v1/reports` route with `auth()` first. Under
`pnpm typecheck` and `pnpm exec node ace test --files=recipe_verified_email_route.spec.ts`, the test
passed 1/1: a guest received 401, an authenticated unverified user received 403, and an authenticated
verified user received 200. Users and tokens were created in the disposable SQLite database; the
route reached its handler only for the verified account. Removing `verifiedAccount()` changed the
unverified result from 403 to 200; restoring it returned the test green. An earlier `examples/api`
fixture check is not used as Session-free evidence because that reference app retains optional
browser-strategy code.
The check covered the API guard and route middleware. See the [example acceptance record](../guide/example-acceptance.md).
