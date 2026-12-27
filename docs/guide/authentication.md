# Authentication integration

How Account Kit signs people in through your existing AdonisJS Auth guard, and how it signs out
old sessions and tokens when credentials change.

For one complete application-owned opaque-token path using the API starter, follow
[Build one account API](core-api.md) first.

## Configuration

Set `authentication` in `defineConfig` to one supported strategy and the name of an **existing** AdonisJS Auth guard. The package does not install or replace a guard. Use one managed route group with either `session` or `access_tokens`; two managed groups over the same accounts are unsupported.

```ts
authentication: {
  strategy: 'session', // or 'access_tokens'
  guard: 'web',         // existing guard name; 'api' in the token example
  canAccess: async (user, trx) => /* application restriction lookup */ true,
  clientLimit: { requests: 10, duration: '1m' },
  identityLimit: { requests: 5, duration: '1m', blockDuration: '20m' },
  tokenAbilities: ['*'],          // token guard only
  tokenExpiresIn: '1d',          // token guard only
  tokenTable: 'auth_access_tokens', // token guard and retained rows after switching to sessions
  tokenType: 'auth_token', // match the native access-token provider
}
```

### Access restrictions

- The `canAccess` callback runs under the account lock before login and on protected access. The
  default callback permits access. A class method keeps the authentication configuration instance
  as `this`, including access to private fields.
- Use `kit.authentication.changeRestriction({ userId, change })` for package-managed restriction
  changes. Its callback writes through the supplied transaction; the package then advances the
  credential revision and applies the selected revocation policy in that transaction. It also
  cancels a pending email change and deletes its proof; an account that has not confirmed its
  address keeps its activation proof. The package cannot tell a restriction from a restore, so
  restoring access cancels a pending change too and the user requests it again. After commit,
  `onCredentialsChanged` receives the `access_restriction` context when that observer is configured.
  An observer failure reports `E_ACCOUNT_KIT_POST_COMMIT`; the restriction and revocation remain committed.
  A transaction failure leaves both unchanged and skips the observer. An unknown `userId` throws
  `E_ACCOUNT_KIT_USER_NOT_FOUND` before `change` runs.
- Account activation is a separate state: an inactive account may hold a limited credential, but
  `requireActive` denies protected actions with HTTP 403 and code `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`.

### Session guard requirements

- AdonisJS Auth and Session, with a **server-side session store** that can destroy the current
  session. The maintained example rejects the cookie session store because a previously issued
  self-contained cookie could be replayed after logout.
- A shared server-side store for multiple application instances; an instance-local memory store is
  suitable only for the single-instance fixture.
- Secure HTTP-only cookies and Shield CSRF protection. JSON requests still require CSRF protection
  when cookies establish authority.
- Remember-me tokens disabled, unless their independent revocation is implemented and tested.
- Trusted proxy addresses configured before using `request.ip()` for the client limiter.
- A fixed public HTTPS origin and explicit CORS/origin policy for your browser client. CORS does
  not authenticate requests.

### Account Kit session guard

`accountKitSessionGuard` from `@kevinjohn/adonisjs-account-kit/auth` is an AdonisJS Auth session
guard that authenticates through Account Kit. It needs `@adonisjs/auth` 10, an optional peer
dependency that only this subpath imports. Use it in `config/auth.ts` in place of `sessionGuard`:

```ts
import { defineConfig } from '@adonisjs/auth'
import { sessionUserProvider } from '@adonisjs/auth/session'
import { accountKitSessionGuard } from '@kevinjohn/adonisjs-account-kit/auth'

export default defineConfig({
  default: 'web',
  guards: {
    web: accountKitSessionGuard({
      provider: sessionUserProvider({ model: () => import('#models/user') }),
    }),
  },
})
```

- `authenticate()` (and so `middleware.auth()`) accepts a session only when it holds the current
  credential revision and, with `sessionManagement`, a live sign-in handle, as
  `kit.authentication.current` checks; otherwise it fails with `E_UNAUTHORIZED_ACCESS`. Read the
  signed-in model as `auth.user`. Concurrent checks share one decision. The guard exposes the
  user and emits `session_auth:authentication_succeeded` after that decision permits access.
  After a transient infrastructure failure, the next check can retry. Remember-me tokens are off.
- `auth.use('web').current()` and `auth.use('web').forRequest()` return what
  `createManagedGuard({ strategy: 'session', name: 'web', ... })` returns for the request, for
  `kit.authentication.current`, `withCurrent`, `login` and `logout`. `createManagedGuard` keeps
  working with a guard built this way. Use these Account Kit operations for sign-in and sign-out.
  Direct native `login()` and `logout()` calls are refused because they bypass credential tracking.
- `authenticateAsClient(user)` creates a sign-in with the `canAccess` checks of `login`, without a
  password, and returns its session data. With the `sessionApiClient` (`@adonisjs/session`) and
  `authApiClient` (`@adonisjs/auth`) Japa plugins registered, `client.get(url).loginAs(user)`
  sends a request as that user. Each `loginAs` request is a new sign-in.
- `@kevinjohn/adonisjs-account-kit/middleware/stale_browser_session` is opt-in router middleware.
  Mount it with `router.use` after `initialize_auth_middleware`. When the session holds a sign-in
  that the configured guard rejects, it revokes that sign-in through
  `kit.authentication.revokeCredential` and clears the session. It throws `RuntimeException` unless
  Account Kit authentication names an `accountKitSessionGuard`. On SQLite its check takes the
  writer lock, as `authenticate()` does.

### Token guard requirements

**Release availability.** The one-hour lifetime, empty ability list and explicit `'provider'`
expiry option below are available from v0.14.0. The v0.13.0 archive defaults to wildcard abilities
and lets the provider set expiry when `tokenExpiresIn` is omitted. See the
[v0.13.0 guide](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/v0.13.0/docs/guide/authentication.md#token-guard-requirements)
for that version's configuration.

- AdonisJS Auth's opaque access-token provider and its token table.
- Tokens issued by Account Kit default to a one-hour lifetime and an empty ability list. Set `tokenExpiresIn`
  to control the lifetime or use `'provider'` to delegate expiry to the configured provider.
  Set `tokenAbilities` to the required abilities, or explicitly use `['*']` for unrestricted abilities.
- These settings apply to tokens issued by Account Kit during password, email-link or social
  sign-in, and when default managed signup signs the account in. The setup command requires a
  positive lifetime. Set `tokenExpiresIn: 'provider'` in the host's raw configuration if the host
  token provider owns expiry.
- The selected guard authenticates the token and checks expiry. Privileged routes must explicitly
  check `user.currentAccessToken.allows('required:ability')` before acting; the example checks
  `invitations:create` before sending an invitation.
- Store bearer credentials only in a client location appropriate to the threat model, send them in
  the `Authorization: Bearer` header, and never put them in URLs or logs.

The maintained [token API reference](../reference/token-reference.md) shows the complete bearer request sequence, proof-link handling, error envelopes, and application-owned route gate.

## How it works

<animated-recording data-animation="../assets/demos/login-throttling.svg">
  <figure class="recording">
    <img src="../assets/demos/login-throttling_still.svg" alt="" />
    <figcaption>
      <p>Five wrong passwords get one generic error, then the address is blocked with 429 even for the right password</p>
    </figcaption>
  </figure>
</animated-recording>

### Login

`kit.authentication.login({ email, password, clientKey }, guard)` checks the package user adapter's
password verifier and selected `canAccess` policy.

- Absent accounts, wrong passwords, denied access and passwordless accounts share
  `E_INVALID_CREDENTIALS`. The managed English fallback is “Authentication failed.”
- These credential failures wait until at least `minRequestMs` has elapsed since verification
  began. This sets a minimum duration. Keep it above the password hash cost.
- The application derives `clientKey` from a trusted request IP, never from a caller-provided
  field.
- The guard port supplies the configured `name` and `strategy` and establishes a real AdonisJS
  session or token. It is an adapter boundary, not another credential store.

### Failed-login limits

| Budget                           | Failures | Window   | Block      |
| -------------------------------- | -------- | -------- | ---------- |
| Per client                       | 10       | 1 minute | none       |
| Per client plus normalised email | 5        | 1 minute | 20 minutes |

- Each attempt reserves both HMAC-keyed budgets before password verification. An exhausted
  budget refuses the attempt with 429 on the managed route. Credential failures retain their
  reservations. Successful checks and unexpected verification errors release the reservations.
- A successful login resets only that identity's failure count; it preserves failures against other
  identities on the shared client.

### Credential revision

Every credential change advances `credentials_changed_at`, and older credentials stop working.

- The session adapter records the current `credentials_changed_at` revision in the session when the
  real guard logs in. The package checks it against the database on each protected request. A
  missing or stale revision fails closed.
- Login rechecks revision and restrictions after provisional establishment, and terminates a
  credential created during an intervening account change. Token login uses the configured
  abilities and expiry, then similarly deletes a provisional token if the revision changed. A login
  that verifies an old password before a committed reset cannot return usable access.
- Package password reset, password change, confirmed-email change, restriction changes, and social
  unlink advance the revision. The revision advances even when repeated changes share one clock
  tick.
- Token mode deletes the user's bearer tokens in the same transaction. Session mode rejects
  stale sessions through the revision check. The explicit keep-current path excludes the
  authenticated token or tracked session from deletion. Managed password changes and
  pending-email corrections use this path. The managed session handler calls the request guard's
  `refresh` method if available. A custom session guard must implement `refresh` and store the new
  revision to keep that session valid. A stale revision is refused on the next protected request
  even if the tracked session row was retained.

These guarantees apply across instances sharing the same database and, for sessions, a shared
session store.

### Inspecting another account

`authentication.inspectAccountAccess({ userId, requireActive }): Promise<AccountAccessSnapshot>`
reads eligibility and credential revision without a credential for that account. It is not
authentication: authorise the caller first, and never expose a route without that check.

Unknown accounts, denied `canAccess`, and unclaimed accounts when `requireActive` is true
share `E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED`, without a reason. Denial timing differs by cause; an HTTP
caller owns any timing floor. An id the database cannot compare with its key column fails as
an error, not a denial.

`revision` is null before the first credential change, otherwise the same string `current`
validates. The consumer owns revision comparison. The adapter and `canAccess` must only read
through the supplied transaction and tolerate its retries.

The snapshot is a point in time; nothing stays held after it returns. It waits for any
in-progress change to the same account, so keep `change` callbacks short. Application-owned
restriction writes must use `changeRestriction` for this guarantee. Never call inspection
from an Account Kit callback or while holding that account's row: it opens its own
transaction and would wait on itself. An `E_ACCOUNT_KIT_POST_COMMIT` means the snapshot was discarded;
a retry is safe.

See the [worked account access inspection recipe](../recipes/account-access-inspection.md) for a
caller-authorised application flow with generic denial handling and revision comparison.

### Verifying a credential in an existing transaction

Use `kit.authentication.currentInTransaction(input, trx)` when the application or a companion
package already owns the transaction. Derive `input` from the authenticated guard. For a session,
include the revision, even when null, and the handle whenever the session holds one. For a bearer
token, pass the user and token IDs from the guard-authenticated user. The native guard validates
the bearer value and its expiry. Account Kit checks that its row still belongs to the configured
provider type and user.

```ts
await db.transaction(async (trx) => {
  const account = await kit.authentication.currentInTransaction(current, trx)
  await trx.from('user_preferences').where('user_id', account.id).update({ theme: 'dark' })
})
```

The method locks the account before its credential. Lock any other required account rows in a
consistent order before verification, then lock application rows after verification. An account
row already locked by the same transaction can be reused. A session without a registry row has
no credential row to lock. On SQLite, the method acquires the Kit writer lock on the supplied
transaction if needed. Call it before unrelated SQLite reads that could prevent taking the writer
lock on a newer snapshot. On MySQL, use a UTC connection and `READ COMMITTED` so account and
application restriction reads see changes committed before the lock was acquired.

Locks and any session-activity refresh belong to `trx`. Account Kit opens no separate transaction.
The caller owns commit, rollback and transaction retries. An invalid or revoked credential or a
denied `canAccess` decision throws `E_ACCOUNT_KIT_INVALID_SESSION`. The caller should let that error
abort the protected operation. The result uses the same account projection as `current`.
`account.active` describes account lifecycle state. An active account can still have an
unconfirmed address.

### Protected requests

The selected guard authenticates a request first. Call `kit.authentication.current(input)` for
safe account data, or `requireActive(input)` for routes that require an active account. Build the input from the
authenticated guard:

- Session requests pass `{ userId, revision }`, including an initial null revision. Also pass the
  authenticated `sessionHandle` whenever the session holds one, even after `sessionManagement` is
  turned off, so a revoked sign-in stays out.
- Bearer requests pass `{ userId, tokenId }`. The package checks that the token row is still
  bound to the user and configured type under the account lock, including when revocation
  follows guard authentication.
- These methods return only ID, email, pending email, password availability, and active state.

`requireActive` refuses an unclaimed account when its pending address matches its sign-in address.
An active account may have an unconfirmed sign-in address or a pending change to a different
address. When a route requires a confirmed address, enforce that policy from the application's
stored verification state.

For an application write that must commit only if the sign-in is still valid, use
`kit.authentication.withCurrent(input, run)`. It runs the `current` checks, then
`run({ account, signInId, trx })` in the same transaction under the account row lock, so a
concurrent revocation or credential change waits for `run`:

```ts
await kit.authentication.withCurrent(current, async ({ account, signInId, trx }) => {
  await trx.table('drafts').insert({ user_id: account.id, sign_in_id: signInId, body })
})
```

- `trx` is the package's transaction. Use it for every write. If `run` throws, the package
  attempts rollback and propagates the failure. If transaction cleanup also fails, an
  `AggregateError` retains both failures.
- The caller's sign-in row is locked too: the registry session (session strategy with a sign-in
  handle) or the token row (access tokens). A logout or token deletion
  therefore waits for `run`. A session without a registry row has no server-side row to lock, so
  its logout only clears the guard's credential and does not wait.
- Lock your own rows inside `run`, through `trx`, never before the call. The lock order is then
  the account row, the sign-in row, then application rows.
- SQLite may retry the transaction, so keep `run` database-only and repeatable.
- `signInId` is the caller's sign-in row under the session strategy with a sign-in handle, and
  `undefined` otherwise.
- `readCredentialRevision()` reads the account’s live revision in the same transaction, including
  earlier changes by that callback. It returns `null` before the first credential change. Call it
  only inside `run`.
- `inspectAccountAccess` remains the read-only inspection that needs no credential.

The maintained example applies `AccountAccessMiddleware` to limited routes and
`ActiveAccountMiddleware` to routes requiring activity, whether package-backed or application-owned. The
email-correction and activation-send routes permit a limited inactive credential while still
checking revocation and restrictions.

Outside the guarantees:

- Any application-owned route that omits the appropriate gate is outside its revocation or
  active-account guarantee.
- Direct application writes to email, password, verification state, restrictions, or provider rows
  are likewise outside package revocation and proof invalidation; use package operations. The
  Lucid save hook still hashes a password on a direct save.

### Related features

[Magic-link sign-in](magic-link.md) issues credentials through the same guard adapter and the same post-issuance re-check. Every credential change also deletes the account's outstanding sign-in links.
[Signed-in devices](signed-in-devices.md) lists an account's sessions or tokens and revokes them individually or all at once.

### Logout and client handling

- **Session JSON client**: first GET `/api/v1/auth/csrf`, retain the HTTP-only session cookie, then
  send the returned CSRF token in `x-csrf-token` on login and other state-changing requests. Login
  regenerates the session identifier. Logout destroys the current server-side session; an old
  cookie fails, and a repeated authenticated logout returns 401 because that credential no longer
  exists.
- **Token mode**: login returns an opaque token, logout deletes the current token, and a repeat
  with the same token returns 401.

Logout does not mean universal revocation; credential changes have the per-guard policy above.
Responses never put credentials in URLs.

### Adding login to an app with signed-in users

Sessions created before Account Kit carry no credential revision, so the session guard rejects them
and those users sign in again. Existing access tokens keep working only while native AdonisJS Auth
accepts them and their rows stay in `authentication.tokenTable`. Account Kit identifies those rows
using both the user ID and `authentication.tokenType`. Changing the session store, session
keys, token table or Auth configuration can sign users out. Before production traffic, test an
existing session, a fresh login, a kept token and a revoked token.

## Files and migrations

- `src/authentication.ts` owns the service and revision checks; `src/config.ts`, `src/types.ts`,
  and `src/errors.ts` define the public contract.
- `configure.ts` emits `add_account_columns_to_users` as the first package migration; it adds `credentials_changed_at` to the users table, and the example includes its matching migration.
- The example's selected-guard controllers, Shield configuration, access middleware, and functional tests show both supported modes.
- The generic service declarations do not import optional Auth or Session packages; the concrete example adapters do.

## Before deployment

1. Back up user and token tables, then review and apply the users-table migration before
   activating authentication.
2. Verify that the existing guard, token table or server-side session store, CSRF middleware,
   trusted proxies, public origin, and application-owned route middleware match the chosen mode.
3. For multiple instances, use a shared limiter and session store, and deploy the middleware
   everywhere before accepting new sessions.
4. Disable remember-me tokens unless their revocation policy is separately enforced.
5. Expect existing browser sessions to sign in again: they have no captured revision.
6. Review direct account writes and move changes that require revocation to package operations.
7. Run the SQLite and PostgreSQL suites plus both packed consumer modes before deployment.
