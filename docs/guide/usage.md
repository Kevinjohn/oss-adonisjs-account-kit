# Usage

`AccountKit` is registered by the package provider and resolved from the AdonisJS container. The
complete application wiring is in the [API consumer example](../../examples/api/README.md), including
routes, validation, central HTTP error mapping, Lucid model setup, and notification callbacks.
See [authentication integration](authentication.md) for the selected guard, session/CSRF
bootstrap, token handling, revocation, and required route middleware.

## Configuration

`expiresIn` accepts positive duration strings or seconds for each feature. The defaults remain:

```ts
expiresIn: {
  passwordReset: '1h',
  emailVerification: '1h',
  invitation: '7d',
  emailChange: '1h',
  magicLink: '15m',
}
```

For example, `expiresIn: { passwordReset: 3600 }` has the same lifetime as `'1h'`.

`users`, `authorize`, `registration.mapFields`, `onInvitationAccepted`,
`onCredentialsChangedTransaction` and `onAccountDeletingTransaction` may come from the
`AccountKitCallbackConfiguration` registry instead of the config file; see
[registering callbacks from a provider](#registering-callbacks-from-a-provider).
Keep application password rules, throttle budgets, and notification delivery policy explicit.

For maintained AdonisJS Mail callbacks, templates, trusted links and delivery classification,
see [account notifications](notifications.md).

The callback names distinguish a link provision from a completed-operation notice:

| Purpose                   | URL callback             | Notification callback               |
| ------------------------- | ------------------------ | ----------------------------------- |
| Forgot password link      | `urls.passwordReset`     | `notify.passwordResetProvision`     |
| Password reset completed  | —                        | `notify.passwordResetCompleted`     |
| Account activation link   | `urls.emailVerification` | `notify.accountActivationProvision` |
| Invitation link           | `urls.invitation`        | `notify.invitationProvision`        |
| Email-change confirmation | `urls.emailChange`       | `notify.emailChangeProvision`       |
| Email changed             | —                        | `notify.emailChanged`               |
| Magic sign-in link        | `urls.magicLink`         | `notify.magicLinkProvision`         |
| Password changed          | —                        | `notify.passwordChanged`            |
| Account deleted           | —                        | `notify.accountDeleted`             |

### Registering callbacks from a provider

To keep application imports out of `config/account_kit.ts`, leave the fields you will register
unset there. In `adonisrc.ts`, list your application provider before the Account Kit provider and
before any provider that resolves Account Kit or its configuration during boot. Register once
from `boot()`. The factory runs when Account Kit configuration first resolves.

```ts
// providers/package_callbacks_provider.ts
import type { ApplicationService } from '@adonisjs/core/types'
import { AccountKitCallbackConfiguration } from '@kevinjohn/adonisjs-account-kit'

export default class PackageCallbacksProvider {
  constructor(protected app: ApplicationService) {}

  async boot() {
    const registry = await this.app.container.make(AccountKitCallbackConfiguration)
    registry.register(async () => {
      const { users } = await import('#services/account_kit/users')
      return { users }
    })
  }
}
```

The factory may return `users`, `authorize`, `mapRegistrationFields` (the config's
`registration.mapFields`), `onInvitationAccepted`, `onCredentialsChangedTransaction` and
`onAccountDeletingTransaction`. Resolve services that depend on Account Kit inside the callback
that uses them. The factory runs as part of building Account Kit, so resolving those services
there can leave the build waiting on itself. The example imports a users adapter module that
can load independently.

A field supplied both by the config and the factory, a second registration, or a registration
after the config first resolved raises `E_ACCOUNT_KIT_INVALID_CONFIGURATION`.

### Capabilities

`enabled` accepts any unique subset of `passwordReset`, `emailVerification`, `invitations`,
`emailPasswordManagement`, `registration`, `socialAuthentication`, `magicLinkLogin`,
`sessionManagement`, `dataExport` and `accountDeletion`. `magicLinkLogin` and `sessionManagement`
are off by default and require the `authentication` config; see [magic-link sign-in](magic-link.md) and
[signed-in devices](signed-in-devices.md). `dataExport` and `accountDeletion` are off by default;
see [account export and deletion](account-data.md). When omitted, registration and invitations are
disabled; applications select either explicitly. Every configuration supplies
`registration.availability`, even when registration is disabled. Configuration validates callbacks needed by enabled capabilities only;
calling an operation from a disabled capability rejects with `E_ACCOUNT_KIT_CAPABILITY_DISABLED`.
An `emailVerification`-only adapter needs `findById`, `markEmailVerified`, and `setPassword`, but
does not need `setEmail`. By default (`emailVerification.completionMode: 'set-password'`), inactive
activation sets a fresh password and revokes prior sessions; with `completionMode: 'confirm-only'`,
activation confirms the address without changing the password or revoking sessions. Active-account
email changes retain their separate proof behaviour. See
[choosing a signup and verification flow](registration.md#choosing-a-signup-and-verification-flow).

The service methods accept structured inputs. `emailVerification.send` returns `'sent'` when a
current activation link is available; it does not prove a message was delivered. Requests during
the one-minute cooldown reuse the link, including a request made while another request's delivery
is still running. If delivery fails and Account Kit clears the cooldown, the next request
can replace the link and attempt delivery immediately. If the reset fails, Account Kit reports
the original delivery error and emits a diagnostic when `NODE_DEBUG=account-kit:verification-resend`
is enabled. A retry may then need to wait until the cooldown ends.

```ts
await kit.passwordReset.request({ email, clientKey })
const valid = await kit.passwordReset.inspect({ token })
const user = await kit.passwordReset.reset({ token, password })

await kit.emailVerification.send({ userId })
const activationValid = await kit.emailVerification.inspect({ token })
await kit.emailVerification.complete({ token, password: freshPassword }) // omit password in 'confirm-only' mode

const invitation = await kit.invitations.send({ actorId, email, role, scope })
const page = await kit.invitations.list({ actorId, limit: 25, scope })
const preview = await kit.invitations.inspect({ token })
const newUser = await kit.invitations.accept({ token, password, registrationData })
await kit.invitations.resend({ actorId, invitationId: invitation.id })
const { url } = await kit.invitations.resend(
  { actorId, invitationId: invitation.id },
  { deliver: 'manual' } // return the link instead of emailing it
)
await kit.invitations.revoke({ actorId, invitationId: invitation.id })

await kit.emailPasswordManagement.changePassword({ actorId, currentPassword, newPassword })
const profile = await kit.emailPasswordManagement.updateProfile({
  actorId,
  currentPassword,
  email,
  registrationData,
})
await kit.emailPasswordManagement.requestEmailChange({ actorId, currentPassword, newEmail })
const emailChangeValid = await kit.emailPasswordManagement.inspectEmailChange({ token })
await kit.emailPasswordManagement.completeEmailChange({ token })

await kit.magicLink.request({ email, clientKey, clientChallenge })
const linkValid = await kit.magicLink.inspect({ token })
const { account, credential } = await kit.magicLink.complete({ token, verifier }, guard)
const signIns = await kit.authentication.sessions.list({ current })
await kit.authentication.sessions.revoke({ current, id })
await kit.authentication.sessions.revokeOthers({ current })
await kit.authentication.sessions.revokeAll({ current })
const document = await kit.accountData.export({ actorId, currentPassword })
await kit.accountData.delete({ actorId, currentPassword })
```

Invitation listing returns `{ items, nextCursor }`. The default page limit is 25 and the maximum is 100. Pass `nextCursor` as `cursor` to fetch the next page; `null` means there are no more rows.

Pages use a cursor over creation time and invitation ID, but each page is a separate query, not a
snapshot. Invitations created, revoked, or expired between requests can change later page results.

## How it works

### A reset link works once, then expires

A password reset proof's lifetime starts after acquiring the account lock and verifying that the
current account still matches the requested address.

Password reset requests consume both a client-key budget and a normalised-email budget. A throttled
request does not replace the currently stored password reset token, so an already-issued unexpired link
remains redeemable. A later successful issuance rotates the user's token and invalidates its
predecessor.

Inspection checks that the proof still belongs to the account's current address without consuming
it. Reset and activation completion each consume their proof under the account lock. In the default
`'set-password'` mode, activation completion also requires a new password, replaces any earlier
password, and invokes the configured credential revocation hook; in `'confirm-only'` mode, it
confirms the address while preserving the existing password and active sessions.

### A resend within one minute keeps the same acknowledgement

Repeated activation requests or requests for the same pending email issue one message while
the matching proof remains live within a minute. They return the same success result without
replacing the link; the request throttle still counts each call. A later resend, a changed
pending address, or one after proof expiry rotates the
single-use proof. Requesting the
confirmed address cancels a distinct pending change and deletes its proof; a new pending address
supersedes the previous one. An inactive account changing its address updates both email columns,
sends an activation link, and stays inactive until that link is completed (with a new password in
`'set-password'` mode, or without a password in `'confirm-only'` mode).
`inspect` and `inspectEmailChange` are read-only checks for browser navigation; submit the link
through the corresponding completion method after an explicit user action.

`updateProfile` is the profile write surface. It accepts an optional `email` and optional
`registrationData` under current-password proof. The email follows the same pending-address
rules as `requestEmailChange`; only fields returned by `registration.mapFields` may reach the
adapter. Supplying registration data requires `UsersAdapter.updateRegistrationData`, which the
maintained Lucid adapter implements through `mapRegistrationData`. The field write and any
pending-address change share one transaction. Return values are reloaded account records;
application HTTP responses should use an explicit account transformer.

Build the password reset `clientKey` from `request.ip()` only after configuring AdonisJS trusted proxies
for the known proxy addresses and forwarded-header policy. Do not accept a client-provided key or
trust arbitrary `X-Forwarded-For` headers. Keep `APP_URL` set to the public HTTPS origin and build
links from that configured value, not from request `Host` or forwarded-host headers.

An invitation carries an opaque `scope` (a team or workspace, or null) next to its opaque `role`.
A normalised address can hold one pending invitation per scope; a second send for the same address
and scope throws `E_ACCOUNT_KIT_INVITATION_PENDING`. Sending an invitation to an address that already belongs
to a user is rejected. `authorize.invite` and `authorize.listInvitations` receive the scope in
`context.scope`; `invitations.list` filters by `scope` when given and lists every scope otherwise.
Accepting any invitation applies every pending invitation for the address in the same transaction,
in ascending `scope` order, calling `onInvitationAccepted` once per invitation. Acceptance does not
recheck the inviter's authorisation. The application's `onInvitationAccepted` callback assigns the
role; the package does not create tenant or team membership records unless the callback does so.
To hand over the link yourself, and who to trust with it, see
[delivering an invitation link yourself](account-operations.md#delivering-an-invitation-link-yourself).

## Adapter and registration data

Prefer `createLucidAdapter(loadUser, options)` for Lucid users, where `loadUser` imports
`#models/user` and returns its default export, as the generated config does. It resolves the model lazily, derives its physical table and requires the default Lucid
connection and an `id` primary-key column. Add
`mapRegistrationData(data, user)` only when account creation needs additional required profile
fields. The callback receives untrusted registration data and the new model instance. Explicitly
validate and assign known fields; never spread request data onto the model. The adapter controls
`id`, `email`, `unverifiedEmail`, `password`, `emailVerifiedAt`, and `role`. Passwords are hashed
before the write transaction with the AdonisJS hash service and stored as is; see
[adapters](adapters.md).

Users tables defined with Drizzle or Prisma, or with no ORM, use the shipped
[Drizzle, Prisma and SQL adapters](adapters.md). If using a custom adapter, implement normalised email equality, a unique email constraint, password
hashing, and transaction-aware reads/writes. Provide `resolveMetadata()` with the physical table
and `primaryKey: 'id'`, or configure `usersTable` as the metadata fallback. The package acquires
the PostgreSQL user-row lock centrally from that metadata; SQLite uses its package-owned singleton
transaction lock. See the [`UsersAdapter` type](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/main/src/types.ts) and the
[adapter contract suite](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/main/src/testing/adapter_contract.ts). Review the
[identity creation contract](identity-creation.md) before enabling creation flows.

<a id="authorization-and-callbacks"></a>

## Authorisation and callbacks

Authorisation callbacks must return exactly `true` to allow. Use `actorId` inputs so the package
loads the actor via the adapter. Invitation resend performs a preflight authorisation transaction,
charges limiter budgets after that transaction commits, then locks and reauthorises before changing
the invitation. Both phases check that the recipient has no account. Send and operator issue
also check recipient eligibility inside the write transaction. Resend and revoke reject invitations
that have expired by the time of the write. Revoke locks and reloads the actor in its deletion
transaction. Resend and revoke lock the users row before the invitation row, so their callbacks receive current actor state and
keep the same lock order as invitation send. Resend callbacks can run in both phases; SQLite
transaction retries can call them again. Keep callbacks read-only and repeatable, and use the
optional authorisation context's `trx` to read current permission state in each phase. The package
does not lock application-owned permission records; lock mutable permission rows through `trx`
when the application's policy requires serialisation. Limiter consumption stays outside the write
transaction to avoid a same-database limiter deadlock with a one-connection SQLite pool.

Invitation send works the same way. `invite` runs once before throttling without a context, then
again inside the insert transaction with `context.trx`, after the package locks the actor row.
SQLite retries can repeat the second call, so keep it read-only through `trx` and repeatable. Lock
the application's membership row through `context.trx` in the second call if a demotion must be
serialised with the send. A denial in the second call does not refund throttle budget.

`onPasswordResetIssuedTransaction(user, trx)` is an optional hook for password reset issuance. After the
issuance limiter and initial email lookup, the package starts its root transaction, locks and
reloads that user, confirms the requested email still matches, and replaces the token before
calling the hook. The hook can check current authority and eligibility and write an audit or
command claim through `trx`. Throwing rolls back the replacement, preserving the previous link.
SQLite may retry the callback, so keep it database-only and repeatable. URL generation,
notification and bearer capture run only after a verified commit.

`onInvitationAccepted(user, invitation, trx)` runs inside the acceptance transaction. Use `trx`
for all application writes, such as role assignment. Throwing rolls back both the account and
application writes. Before it locks the account or an invitation, the acceptance locks the users
rows of the pending invitations' inviters, and the account's own row when it already exists,
ascending by the string form of their ids. When `invitation.inviterId` is not null, the hook can
therefore lock the inviter with `kit.users.lock(trx, invitation.inviterId)`. Lock no other account in it, or PostgreSQL and MySQL
can deadlock. One case remains: someone who first invites the address while the acceptance is
running may not be locked in advance, so locking them can still deadlock.

The shared new-password policy applies to registration, reset, invitation acceptance, activation,
and password change. The service ceiling is 256 Unicode code points. Login still checks an existing
password even when the new-password policy would reject it.

Use `onCredentialsChangedTransaction(user, context, trx)` for token/session revocation that must
commit atomically with a password or email change. The context contains `operation`,
`operationId`, and `userId`. It is mutually exclusive with the legacy
`onCredentialsChanged(user, context)` post-commit callback. The package also invokes the dedicated
`notify.passwordResetCompleted` or `notify.passwordChanged` notice for the corresponding password
operation. `onSessionsRevokedTransaction(user, context, trx)` is the transactional hook for
`authentication.sessions.revoke` and `revokeOthers`; see
[Signed-in devices](signed-in-devices.md#rows-bound-to-a-sign-in).

`onLifecycleEvent(event)` receives safe event identifiers after commit. Payloads contain IDs and an
operation ID, not tokens, email addresses, passwords, or notification URLs. Events started by an
operator command also carry `source: 'operator'`; the property is absent otherwise. Treat this callback as
best-effort post-commit delivery; use a transactional outbox if the consumer requires durable
delivery.

## Transactions and callbacks

Package write operations manage their own root transactions and reject execution inside an active
global transaction. `authentication.withCurrent` is how an application joins one of those
transactions. All adapter methods receiving `trx` must use that transaction. Keep database
writes in `onInvitationAccepted` and the transaction-aware credential hook inside the supplied
transaction. Do not send mail or call external services from transaction callbacks.
Packages built on Account Kit import the same runner, row lock and timestamp helpers from
`@kevinjohn/adonisjs-account-kit/transaction`; see the
[application-owned integration guide](application-owned-integration.md#transaction-helpers-for-packages-built-on-account-kit).

SQLite uses the package-owned `account_transaction_lock` singleton row to serialise account
transactions, then may retry write contention. Therefore transaction callbacks can run more than
once and must be repeatable. The lock migration must be applied before package writes. PostgreSQL
uses row-level locks and does not retry failed transactions. Transient database errors can
propagate on either dialect.

Notifications and lifecycle callbacks run after commit. An `E_ACCOUNT_KIT_DELIVERY` means only delivery effects
failed. An `E_ACCOUNT_KIT_POST_COMMIT` means an observer or commit listener failed and includes
the cause of any delivery that also failed. Both expose `committed: true`. Do not retry a committed account mutation as if it
had rolled back. If delivery must survive process failure, write an outbox row in the transaction
and deliver it from an application-owned worker. See the
[production boundaries](production-boundaries.md#durable-notifications).

## HTTP and error handling

The package does not define application routes, request validators, session policy, or password
requirements. Validate request bodies and path IDs in the application. Map package errors centrally
using their `E_ACCOUNT_KIT_*` code and status metadata; do not expose internal messages or causes.
At the HTTP boundary, map missing and unauthorised invitation-management results to the same
not-found code and response body to avoid revealing the invitation's existence. The exception
classes retain separate codes for application-side diagnosis.

These are service exception defaults. The maintained HTTP reference maps proof failures to 400
with a generic response and retains Vine request validation at 422.

| Error                                        | Code                                         | Status |
| -------------------------------------------- | -------------------------------------------- | -----: |
| `E_ACCOUNT_KIT_INVALID_INPUT`                | `E_ACCOUNT_KIT_INVALID_INPUT`                |    422 |
| `E_ACCOUNT_KIT_INVALID_TOKEN`                | `E_ACCOUNT_KIT_INVALID_TOKEN`                |    400 |
| `E_ACCOUNT_KIT_THROTTLED`                    | `E_ACCOUNT_KIT_THROTTLED`                    |    429 |
| `E_ACCOUNT_KIT_AUTHORIZATION`                | `E_ACCOUNT_KIT_AUTHORIZATION`                |    403 |
| `E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED` | `E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED` |    404 |
| `E_ACCOUNT_KIT_INVITATION_NOT_FOUND`         | `E_ACCOUNT_KIT_INVITATION_NOT_FOUND`         |    404 |
| `E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED`       | `E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED`       |    403 |
| `E_ACCOUNT_KIT_NO_PASSWORD`                  | `E_ACCOUNT_KIT_NO_PASSWORD`                  |    403 |
| `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED`     | `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED`     |    409 |
| `E_ACCOUNT_KIT_INVITATION_PENDING`           | `E_ACCOUNT_KIT_INVITATION_PENDING`           |    409 |
| `E_ACCOUNT_KIT_DELIVERY`                     | `E_ACCOUNT_KIT_DELIVERY`                     |    500 |
| `E_ACCOUNT_KIT_POST_COMMIT`                  | `E_ACCOUNT_KIT_POST_COMMIT`                  |    500 |
| `E_ACCOUNT_KIT_CAPABILITY_DISABLED`          | `E_ACCOUNT_KIT_CAPABILITY_DISABLED`          |    500 |

`E_ACCOUNT_KIT_THROTTLED` also exposes `retryAfterSeconds`. `E_ACCOUNT_KIT_POST_COMMIT` exposes `committed: true`.
`E_ACCOUNT_KIT_CAPABILITY_DISABLED` usually indicates a route or operation is enabled without its
corresponding capability; it is generally an application configuration issue and should not be
returned as a generic server detail.

Password reset request endpoints must always return the same generic acknowledgement for known and unknown
accounts. Suppress both `E_ACCOUNT_KIT_DELIVERY` and `E_ACCOUNT_KIT_POST_COMMIT` for that operation at the HTTP
boundary, then return the acknowledgement. Do not return error codes, delivery status, or callback
details to the requester. `minRequestMs` defaults to 300ms as a mitigation against timing
differences; it is not a guarantee that all requests take the same time.

See the maintained [API reference](../reference/token-reference.md) and its named controllers for
illustrative route behaviour. Adapt it to the application's own transport and error response
conventions.

## Fake an account operation in a test

Use `fakeAccountKit` to exercise how an application handles a particular Account Kit result.
The fake applies to the booted application's Account Kit service, including imports from
`/services/main` and managed routes that resolve the service from the application's container.
Methods you leave out still call the original implementation. This example uses managed email
verification routes mounted under `/api/v1`.

```ts
import app from '@adonisjs/core/services/app'
import { test } from '@japa/runner'
import { fakeAccountKit } from '@kevinjohn/adonisjs-account-kit/testing'

test('reports a valid email verification link', async ({ client }) => {
  using fake = await fakeAccountKit(app, {
    emailVerification: {
      inspect: async ({ token }) => token === 'verification-test-token',
    },
  })
  void fake

  const response = await client
    .get('/api/v1/auth/email-verification/verification-test-token')
    .send()
  response.assertStatus(200)
  response.assertBody({ valid: true })
})
```

Read methods through the service inside the test scope. `using` restores the original service on
scope exit, even after an assertion or request fails. To restore it earlier, call `fake.restore()`.
Keep tests that share an application sequential while a fake is active. Each application supports
one active fake at a time.

## Files and migrations

Configure generates `config/account_kit.ts` and the package migration files. The reset-token
stub is `create_password_reset_tokens.stub` and generates
`*_account_kit_create_password_reset_tokens.ts`, creating `password_reset_tokens`. Existing
application-owned config and migration files are preserved.
The implementation lives in `src/password_reset.ts`; import the public `AccountKit` and input
types from the package root or its documented type entry point.

## Before deployment

Implement the callbacks for enabled capabilities, adapt application calls and imported input
types, and update lifecycle listeners to `password_reset.requested`. The email-verification event
remains `verification.completed`; all other lifecycle events and `E_ACCOUNT_KIT_*` error codes
also retain their names. An inactive account becomes active when its current email is verified;
the canonical state now uses `email` and `unverifiedEmail`; `emailVerifiedAt` is audit metadata.

No old service names, exported input aliases, or dual config keys are supplied.
