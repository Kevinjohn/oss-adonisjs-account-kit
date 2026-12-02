# API-only login with access tokens

Use this for mobile apps, SPAs on another domain, or any client that sends
`Authorization: Bearer <token>`.

## 1. Configure the guard

You need AdonisJS Auth with the opaque access-token guard and its `auth_access_tokens` table. The
API starter kit has both. Point Account Kit at the existing guard:

```ts
// config/account_kit.ts
authentication: {
  strategy: 'access_tokens',
  guard: 'api',
  tokenTable: 'auth_access_tokens',
  tokenType: 'auth_token',
  tokenExpiresIn: '30d',
  tokenAbilities: ['*'],
  canAccess: async () => true, // replace with your application restriction lookup
},
onCredentialsChangedTransaction: async () => {},
```

The starter's `User.accessTokens` provider uses `auth_access_tokens` and the storage type
`auth_token`. Match `tokenTable` and `tokenType` to the provider's `table` and `type` options.
If two models share the table, configure distinct provider types even if they already use
different bearer prefixes. The prefix controls the bearer format. The type identifies stored rows.

With `access_tokens`, a password reset deletes the rows for the user and configured type in the
password transaction. The starter's protected `api` routes then reject those bearer values.
Account deletion uses the same ownership scope, including for retained tokens after a switch to
sessions. A shared table needs a schema that supports multiple owner types. A foreign key that
cascades from `users.id` on `tokenable_id` alone can still delete rows for other owner types when
the database deletes the user.
Password change and confirmed email change use the same revision policy. The example `canAccess`
allows every account through Account Kit authentication calls. The unchanged starter login and
`api` middleware use their own checks, so enforce suspension there separately if needed.
`tokenExpiresIn` and `tokenAbilities` configure Account Kit token issuance, not the starter's
direct token issuance.

The example explicitly sets `tokenAbilities: ['*']`, which makes
`currentAccessToken.allows(...)` true for every ability. A narrower ability list can limit which
operations a token is intended to call, but abilities alone do not authorise access to a workspace,
record, or role. Keep the application's resource and role policy check on the route as well.
The empty `onCredentialsChangedTransaction` is appropriate only if the application holds no other
credentials. Revoke application-owned sessions, remember-me credentials or API keys in that
callback using its transaction when your policy requires them to end on a credential change.
The [reset tutorial](../guide/getting-started.md) exercises two starter tokens across a reset.

## 2. Adapt the guard

Account Kit establishes and terminates tokens through a small adapter, so it can undo a login that
raced with a password change:

```ts
// app/services/account_kit_guard.ts
import User from '#models/user'

export function accessTokenGuard() {
  return {
    strategy: 'access_tokens' as const,
    name: 'api',
    async establish(
      userId: number | string,
      abilities: string[],
      expiresIn: string | number | null
    ) {
      const user = await User.findOrFail(userId)
      const token = await User.accessTokens.create(
        user,
        abilities,
        expiresIn === null ? undefined : { expiresIn }
      )
      return { userId, identifier: token.identifier, value: token.value!.release() }
    },
    async terminate(credential?: {
      userId: number | string
      identifier: number | string | BigInt
    }) {
      if (!credential) return
      const user = await User.findOrFail(credential.userId)
      await User.accessTokens.delete(user, credential.identifier)
    },
  }
}
```

## 3. Log in and out

```ts
// app/controllers/access_tokens_controller.ts
import type { HttpContext } from '@adonisjs/core/http'
import accountKit from '@kevinjohn/adonisjs-account-kit/services/main'
import User from '#models/user'
import { accessTokenGuard } from '#services/account_kit_guard'

export default class AccessTokensController {
  async store({ request }: HttpContext) {
    const { email, password } = request.only(['email', 'password'])
    const result = await accountKit.authentication.login(
      { email, password, clientKey: request.ip() },
      accessTokenGuard()
    )
    return { user: result.account, token: result.credential.value }
  }

  async destroy({ auth }: HttpContext) {
    const user = auth.use('api').getUserOrFail()
    await accountKit.authentication.revokeCredential({
      async terminate() {
        if (user.currentAccessToken)
          await User.accessTokens.delete(user, user.currentAccessToken.identifier)
      },
    })
    return { message: 'Logged out' }
  }
}
```

Failed logins throw `E_INVALID_CREDENTIALS` with one generic message for every cause. Map it to
401 in your exception handler; see the [error reference](../reference/errors.md).

## 4. Protect routes

Use the normal `auth` middleware for authentication. Then confirm the token is still bound to the
account, and for routes that need a confirmed email, that the account is active:

```ts
const user = auth.use('api').getUserOrFail()
const input = { userId: user.id, tokenId: user.currentAccessToken?.identifier?.toString() }
await accountKit.authentication.current(input) // signed in, any account
await accountKit.authentication.requireActive(input) // signed in and email confirmed
```

The example's
[verified account middleware](../../examples/api/app/middleware/verified_account_middleware.ts)
wraps this.
Check abilities and application policy on privileged routes. For example:

```ts
if (!user.currentAccessToken.allows('invitations:create')) return response.forbidden()
if (!(await canInviteToWorkspace(user, workspaceId))) return response.forbidden()
```

The second check decides whether this user may invite someone to this workspace. The ability check
alone does not prove that authority; when the issued ability is `'*'`, it always passes.

## Further reading

- [Authentication integration](../guide/authentication.md): limits, revision checks and logout details.
- [Token API reference](../reference/token-reference.md): the full request sequence of the example app.
