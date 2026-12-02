# Browser login with sessions

Use this when your frontend is served from the same site as the API, for example an Inertia app
or server-rendered pages.

## Requirements

- AdonisJS Auth with a session guard (here called `web`).
- `@adonisjs/session` with a **server-side store** such as `database` or `redis`. The cookie store
  is not supported: a copied cookie would keep working after logout.
- Shield CSRF protection.
- Remember-me tokens turned off, unless you revoke them yourself on credential changes.

## 1. Configure

```ts
// config/account_kit.ts
authentication: {
  strategy: 'session',
  guard: 'web',
  canAccess: async (user, trx) => true, // replace with your suspended-account check
},
onCredentialsChangedTransaction: async () => {},
```

On every credential change, Account Kit advances `users.credentials_changed_at`. Each session
stores the revision it signed in with, and older sessions are rejected on their next request.

## 2. Adapt the guard

Add `app/services/session_guard.ts`:

<!-- source: ../../examples/hypermedia/app/services/session_guard.ts#session_guard -->

```ts
import User from '#models/user'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Lets Account Kit sign users in and out through the existing `web` session guard. The stored
 * revision is checked on every request by the session revision middleware.
 */
export function accountKitSessionGuard(ctx: Pick<HttpContext, 'auth' | 'session'>) {
  const guard = ctx.auth.use('web')
  return {
    strategy: 'session' as const,
    name: 'web',
    async establish(userId: number | string, revision: string | null) {
      ctx.session.regenerate()
      await guard.login(await User.findOrFail(userId))
      ctx.session.put('accountKitRevision', revision ?? '')
      return undefined
    },
    async terminate() {
      await guard.logout()
      ctx.session.clear()
      ctx.session.regenerate()
    },
  }
}
```

## 3. Log in

Configure the application's trusted proxies before deriving `clientKey` from `ctx.request.ip()`.
Follow the [application security requirements](../guide/security.md#what-the-application-must-do);
Account Kit does not configure proxy trust.

```ts
import accountKit from '@kevinjohn/adonisjs-account-kit/services/main'

const result = await accountKit.authentication.login(
  { email, password, clientKey: ctx.request.ip() },
  accountKitSessionGuard(ctx)
)
```

## 4. Check the revision on each request

Add middleware that passes the stored revision to Account Kit so stale sessions fail closed:

```ts
const revision = ctx.session.get('accountKitRevision')
const input = {
  userId: ctx.auth.use('web').getUserOrFail().id,
  // '' means "signed in before any credential change"; a missing value must fail closed.
  ...(revision === undefined ? {} : { revision: revision === '' ? null : revision }),
}
await accountKit.authentication.current(input) // or requireActive(input) for routes that require an active account
```

The example's
[account access middleware](../../examples/api/app/middleware/account_access_middleware.ts) does
this; copy it, or let `account-kit:setup` generate one for you.

## Further reading

- [Authentication integration](../guide/authentication.md)
- [Session reference](../reference/session-reference.md): CSRF bootstrap and the full browser sequence.
