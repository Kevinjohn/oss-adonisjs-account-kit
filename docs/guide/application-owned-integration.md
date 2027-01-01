# Application-owned integration

Use this guide for the service-integration mode, where the application owns its HTTP routes and
controllers and calls Account Kit's public account operations. Account Kit also provides an optional
managed-backend mode, explicitly enabled during onboarding, where the package maintains selected
HTTP endpoints while the application owns its frontend and application-specific policies. This
guide describes service integration; the [setup guide](setup.md), [managed HTTP contract](managed-http.md),
and [developer evaluation record](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/main/docs/maintainers/developer-evaluation.md) cover the managed mode. Choosing the
existing `web` session or `api` access-token guard below is an authentication choice within the
application-owned mode, not a choice between consumption modes. Account Kit does not register these
application-owned routes, choose the application's response format, or replace its authentication
guard. The [API consumer example](../../examples/api/README.md)
shows a complete AdonisJS application. Its [route table](../../examples/api/start/routes.ts),
[session reference](../reference/session-reference.md), and
[access-token reference](../reference/token-reference.md) give the concrete paths, payloads, guard setup,
and responses this guide summarises.

## Dynamic providers

If the configure hook cannot inspect `adonisrc.ts`, ensure your dynamic provider list includes
`@kevinjohn/adonisjs-account-kit/account_kit_provider` exactly once. Keep existing entries.
If `defineConfig` takes a variable, expose its settings, commands and providers in an object
literal so the hook can preserve and extend the command list:

```ts
export default defineConfig({
  ...applicationConfig,
  commands: [...(applicationConfig.commands ?? [])],
  providers: applicationConfig.providers,
})
```

After confirming the provider is already registered, rerun:

```sh
node ace configure @kevinjohn/adonisjs-account-kit --provider-registered
```

This flag leaves the provider expression as it is while configure completes the remaining
setup. Configure checks the commands array and preserves an existing Account Kit command entry.
Then continue with the migrations and doctor command in the
[manual configure steps](../../README.md#configure-manually).

## Configuration

Configure the user adapter, enabled capabilities, registration availability, password policy,
authorisation and notification callbacks in `config/account_kit.ts` with `defineConfig`. The API
example uses a lazy Lucid user adapter and explicitly maps validated registration data; it never
spreads request fields onto the user model. Account Kit accepts new passwords from 8 to 256
Unicode code points by default. Applications may choose a stricter `passwordPolicy` and matching
validators for new passwords; login remains compatible with existing credentials. See the
[example configuration](../../examples/api/config/account_kit.ts), [registration guide](registration.md),
and [service configuration guide](usage.md#configuration) for options and defaults. For maintained
mail, use `createActionUrls` with fixed public backend and frontend origins and
`createMailNotifications` with the application's sender; configure `delivery` as
`best-effort` or declare `durable` only after the application worker meets the documented checks.
See [account notifications](notifications.md) for the full Mail contract.

The package provider does not generate or automatically register these example routes. The API
fixture owns them under `/api/v1`:

| Route                                                                                                                                                            | Application responsibility                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/auth/signup`, `POST /api/v1/auth/login`                                                                                                            | Validate credentials and profile fields; register through the service and establish the selected guard. |
| `GET /api/v1/auth/csrf`                                                                                                                                          | Session mode only: return a non-cacheable CSRF token and session cookie.                                |
| `POST /api/v1/auth/password-reset`, `GET`/`POST /api/v1/auth/password-reset/:token`                                                                              | Return a generic request acknowledgement; inspect without consuming, then complete explicitly.          |
| `GET`/`POST /api/v1/auth/email-verification/:token`                                                                                                              | Inspect without consuming, then activate with a fresh password.                                         |
| `GET`/`POST /api/v1/auth/email-change/:token`, `GET`/`POST /api/v1/auth/invitations/:token`                                                                      | Inspect links without consuming; complete only after explicit client action.                            |
| `GET`/`PATCH /api/v1/account/profile`, `POST /api/v1/account/password`, `POST /api/v1/account/email-verification/send`                                           | Authenticate the actor, apply account-access or active-account middleware, and allowlist the response.  |
| `POST /api/v1/account/logout`, `POST`/`GET /api/v1/account/invitations`, `POST /api/v1/account/invitations/:id/resend`, `DELETE /api/v1/account/invitations/:id` | Apply the selected guard and application invitation authorisation.                                      |

The fixture selects either the existing `web` session guard or `api` access-token guard through
`ACCOUNT_KIT_AUTH_STRATEGY`.

For the single opaque-token API path, use the example's [copy maps](../../examples/api/README.md#copy-maps)
to choose the minimum files and keep each route's guard in front of its handler. The package
provides account operations and migrations; the application owns its route definitions, request
validators, response language, enabled capabilities, access rules, role definitions, and callback
policy. Copy the matching application files and adapt those decisions to your schema and policy;
the example's test helpers and captured delivery fixtures are not application runtime features.

For browser sessions, the reference cookie uses `SameSite=Lax`, so this setup is intended for a
same-site browser deployment. A CORS origin allowlist alone does not enable cross-site cookies; do
not infer that a cross-site browser deployment is supported from CORS configuration.

Account Kit is available from the AdonisJS container after its provider is configured:

```ts
import app from '@adonisjs/core/services/app'
import { AccountKit } from '@kevinjohn/adonisjs-account-kit'

const kit = await app.container.make(AccountKit)
```

This shows provider and container resolution explicitly. For ordinary controller examples, the
short default service import is `import accountKit from '@kevinjohn/adonisjs-account-kit/services/main'`.

Keep each route's middleware and capability selection explicit. Apply the selected authentication
integration before loading an actor, and apply active-account or application authorisation checks
where the operation requires them. The [authentication guide](authentication.md) and the two
reference guides document CSRF, session revision checks, token revocation, and route protection.

## How it works

Account Kit owns the account transaction: tokens, locking, revocation and events. Your app owns the
HTTP layer, validation, authorisation and the user model.

### Transaction helpers for packages built on Account Kit

A package that stores its own rows next to accounts, such as team memberships, needs the same
transaction behaviour as the package's hooks. `@kevinjohn/adonisjs-account-kit/transaction` exports
the helpers the package uses itself; they are stable public API.

- `new TransactionManager(db).run(callback)` runs `callback(trx)` in a root transaction. On SQLite it takes the
  `account_transaction_lock` writer lock first, so the package's transactions and yours serialise,
  and it may retry the callback on write contention. On MySQL it runs at `READ COMMITTED` on a UTC
  connection. On every engine a commit failure is reported instead of swallowed. A
  `E_ACCOUNT_KIT_POST_COMMIT` means the writes committed and a step after the commit failed, so do not run
  the callback again. The error does not carry the callback's value, so a committed result is never
  mistaken for a rollback: to keep it, assign it from inside the callback (each retry overwrites it)
  and read it only after `error instanceof E_ACCOUNT_KIT_POST_COMMIT`, because a rollback can leave it
  assigned too. It refuses to run inside a Lucid global transaction or inside another
  package transaction: use the `trx` you were given instead.
- `manager.lockRow(trx, table, id)` locks the row with that `id` with `select ... for update` on PostgreSQL
  and MySQL. On SQLite, pass the transaction from `TransactionManager.run` or an Account Kit hook,
  which already holds the writer lock. An ordinary Lucid transaction is rejected.
- `sqlTimestamp(client, at)` is the UTC value to write or compare for a timestamp column on the
  client's dialect. `readTimestamp(value)` reads the column as a UTC Luxon `DateTime`, and
  `readIsoTimestamp(value)` returns an ISO 8601 UTC string. Both read helpers return `null` for a
  missing value.
- `kit.users.findById(userId, trx?)` and `kit.users.findByEmail(email, trx?)` read an
  `AccountUser` through the configured users adapter, or return `null` when the adapter finds no
  match. Pass the current `trx` so the adapter sees writes in that transaction. Supply a
  trimmed, lowercase email. A missing adapter method rejects with
  `E_ACCOUNT_KIT_INVALID_CONFIGURATION` and names that method in `field`.
- `kit.users.findByIds(userIds, trx?)` reads several accounts as a `Map` keyed by the ids passed
  in; unknown ids are absent. The maintained adapters use one query per 500 ids, plus one
  for each missing id that is not a plain integer of up to 15 digits, such as an unknown UUID. An adapter
  without `findByIds` is asked through `findById`, one query per distinct id.
- `kit.users.lock(trx, userId)` uses the users adapter's table metadata to lock the user's row.
  Acquire the lock before reading and changing state tied to that user. On SQLite, use the
  transaction from `TransactionManager.run` or an Account Kit hook so the writer lock is held.
- `kit.authentication.assertGuard({ name, strategy })` checks that the guard matches the name
  and strategy configured in `config/account_kit.ts`. Call it before using the guard to read a
  credential for application middleware.

Callbacks are database-only and must be repeatable: no mail, no network, and nothing that cannot
run twice on SQLite.

### Validate requests before calling account operations

Use AdonisJS validators to normalise and validate request bodies, query values, and route
parameters. Pass only the validated fields required by the operation. For authenticated actions,
derive `actorId` from the authenticated user; never accept a caller-supplied identifier as proof of
authority. The example's [validators](../../examples/api/app/validators) and
[named controllers](../../examples/api/app/controllers) show this boundary.

For example, validate a password change and derive its actor from the authenticated guard before
calling the service:

```ts
import accountKit from '@kevinjohn/adonisjs-account-kit/services/main'

const actor = await auth.getUserOrFail()
const { currentPassword, newPassword } = await request.validateUsing(credentialChangeValidator)
const kit = accountKit

let revision: string | null
try {
  ;({ revision } = await kit.emailPasswordManagement.changePassword({
    actorId: actor.id,
    currentPassword,
    newPassword,
    // Keep this session; every other session and token ends.
    keepCurrent: { sessionHandle: session.get(handleKey) },
  }))
} catch (error) {
  // A follow-up failed after commit: the change stands, so keep this session on its revision.
  const committed = passwordChangeRevision(error)
  if (committed === undefined) throw error
  reportCommittedFailure(logger, error, 'account_password.change')
  revision = committed
}
// `handleKey` and `revisionKey` are the keys your guard's `establish` wrote. Regenerating gives the
// session a new id, so a copied cookie for it does not survive the change.
session.regenerate()
session.put(revisionKey, revision ?? '')

return response.ok({ changed: true })
```

For a token guard, pass `keepCurrent: { tokenId }` with the current token's identifier instead; the
token survives and needs no refresh. Without `keepCurrent`, the change signs out every session and
token, including the caller's.

Import `passwordChangeRevision` from `@kevinjohn/adonisjs-account-kit`, and
`reportCommittedFailure` from the reference diagnostic helper. The logger is the request logger. This
handling matters because a delivery, observer, or commit-listener error can be reported after the
password change and credential revocation have committed. `passwordChangeRevision(error)` returns
the revision that change wrote for either failure, so the session survives; return the success
response and do not invite a retry as if the change rolled back. The example's [password-change action](../../examples/api/app/controllers/account_password_controller.ts)
uses this service contract and safe diagnostic.

The signup route follows the same boundary: validate the email, password, confirmation and
application fields, then call `kit.registration.register({ email, password, registrationData })`.
In application mode, pass the trusted admission callback as the second argument. The callback
runs with the normalised address and the signup transaction. The package creates the inactive account and hashed activation proof together. Map
`E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` to the same email-field validation response for every
existing account state. If link delivery or a post-commit observer fails, the account has already
committed; return the documented recovery guidance and do not retry registration as if it rolled
back. The [registration guide](registration.md) documents the capability and its availability modes.

When `updateProfile` corrects an inactive account's address with `keepCurrent`, read `revision`
from the returned account to refresh the kept session. When `isCommittedFailure(error)` is true,
the same field on the error carries the committed revision. Refresh the session to that value
before handling the follow-up failure. A correction starts a new activation proof and emits
`registration.email_corrected`. Retrying the same address during a live activation cooldown
keeps the existing proof and does not advance the revision again.

### Keep HTTP policy in the application

Controllers choose status codes, response bodies, and route middleware. The reference exception
handler passes the request's `Accept` header to `accountErrorResponse` and sends its result as is:
the same status, code, body, `Content-Type` and headers (`Vary: Accept`, `Cache-Control: no-store`
and `Retry-After` on throttling) as the managed routes. Package errors become
`{ errors: [{ code, message }] }`, or `{ errors: [{ code, title }] }` when the client accepts
JSON:API. A plain JSON entry carries `field` when the error names one, and `committed: true` marks
an `E_ACCOUNT_KIT_POST_COMMIT`. Pass `proof` to get the per-kind invalid-token code. Invalid credentials map to 401; request-schema failures remain Vine 422 responses.
Successful login returns 200 and throttled login returns 429 with `Retry-After`. Duplicate signup is
also a Vine 422, deliberately using the same email-field response for every existing account state:
`{ errors: [{ field: 'email', rule: 'unique', message: 'The email has already been taken' }] }`.
Password-reset requests and completions return 202, including committed delivery failures; signup
returns 200 after guard establishment or 202 with recovery guidance after account commit. Proof
inspection succeeds with 200 and invalid, expired, replayed, or mismatched proofs return a generic
400 with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Do not return internal causes
or log proofs, full URLs, passwords, provider data, or unnecessary personal data.

At the HTTP boundary, return the same 404 code and body for an invitation that is missing and one
the actor is not authorised to manage. The service may retain separate exceptions for private
diagnosis.

For example, an invalid login is a 401 with code `E_INVALID_CREDENTIALS`; the same
safe response covers a missing account, wrong password, passwordless account, or denied access.
Proof failures use `E_ACCOUNT_KIT_INVALID_PASSWORD_TOKEN` for reset links, `E_ACCOUNT_KIT_INVALID_EMAIL_TOKEN` for activation
and email-change links, and `E_ACCOUNT_KIT_INVALID_TOKEN` for invitation inspect/accept. The request
validator remains the source of field-level 422 errors.

Preserve operation-specific disclosure rules. Password-reset requests return the same acknowledgement
for known and unknown addresses, even after committed notification failure. A throttled request
does not replace the live reset proof; a later successful issuance rotates it. Proof tokens travel
in path segments, so redact token values on all four complete proof routes—not just matching path
suffixes—in application, proxy, tracing, and error logs:

- `/api/v1/auth/password-reset/:token`
- `/api/v1/auth/email-verification/:token`
- `/api/v1/auth/email-change/:token`
- `/api/v1/auth/invitations/:token`

Also redact full URLs and `Authorization` headers. For committed failures, use a safe operation marker
in application logs and return the success or recovery response appropriate to that operation; do
not retry a mutation as if it rolled back. See
[HTTP and error handling](usage.md#http-and-error-handling),
[token responses](../reference/token-reference.md#how-it-works), and
[notifications](notifications.md) for the current contracts.

### Let package operations own account writes

Call the public operation for registration, password resets, email verification, invitations, and
email or password changes. Login calls `kit.authentication.login` with an adapter for the selected
existing AdonisJS guard. Keep related application writes in package transaction callbacks and use
the provided `trx`. Do not put package writes inside an application-wide transaction or call
external services from transaction callbacks. The [registration guide](registration.md) and
[authentication guide](authentication.md) describe these service contracts.

In the default `'set-password'` mode, activation completion uses
`emailVerification.complete({ token, password })`: the address owner sets a fresh password,
replacing any pre-verification password, and the selected guard adapter rejects credentials issued
before that proof. With `emailVerification.completionMode: 'confirm-only'`, activation uses
`emailVerification.complete({ token })` without changing the password or revoking active sessions;
the existing limited session becomes active on the next request. See
[choosing a signup and verification flow](registration.md#choosing-a-signup-and-verification-flow).
Apply `ActiveAccountMiddleware` to routes that require an active account. The new-password ceiling
applies across registration, reset, invitation acceptance, activation, and password changes; login
remains compatible with existing passwords.

The application owns notification transport. Maintained AdonisJS Mail callbacks use `sendLater`
after the account operation commits; this queues according to the application's Mail transport,
not an Account Kit outbox. The default best-effort mode does not retry a lost or failed message.
Failures before queue acceptance surface as `E_ACCOUNT_KIT_DELIVERY` or `E_ACCOUNT_KIT_POST_COMMIT` after commit; a
later Mail transport failure is reported by Mail. Log only safe operation IDs and message kinds.
`onLifecycleEvent` carries safe event identifiers and operation IDs after commit; keep those
diagnostics separate from message URLs and delivery payloads.
For durable delivery, persist an application outbox intent transactionally and deliver it from an
application worker. The [notification guide](notifications.md) defines the durability boundary and
required worker behaviour; the fixture's sample dispatcher is not production outbox infrastructure.

### Replace one route at a time

When an application needs different policy or response behaviour, keep that route application-owned
and call the relevant public operation from its controller. For example, replacing
`PATCH /api/v1/account/profile` still calls `emailPasswordManagement.updateProfile` with the guard's
actor ID and returns an explicit allowlist of account fields. Retain the route's authorisation,
validation, proof redaction, and response disclosure checks; other routes can keep their existing
controllers. The [service usage guide](usage.md) lists public operations and the
[compatibility guide](../reference/compatibility.md) states the supported adapter and database boundary.

## Files and migrations

The application owns its routes, controllers, validators, exception handler, authentication
middleware, user model, and notification delivery. Configure adds the package provider,
`config/account_kit.ts`, and package migrations when those files are absent. The
[API consumer fixture's copy maps](../../examples/api/README.md#copy-maps) show the source-to-destination
files for each flow. The `authorize`, registration field mapping, and
validator examples are application policy to adapt. Test-only notification capture and the sample
dispatcher/outbox are called out separately; use [notification guidance](notifications.md) for a
production mail transport or durable worker. Package setup does not register the fixture's HTTP
routes; resolving `AccountKit` only provides its services.

## Before deployment

1. Configure capabilities and `registration.availability`, align the application password
   validator with `passwordPolicy` and the shared service bounds, then review generated config and
   migrations before applying them.
2. Select the existing `web` session or `api` access-token guard. For session mode, configure a
   server-side store and CSRF middleware; for both modes, set trusted proxies before deriving
   limiter keys and protect every application-owned route.
3. Define request validators, middleware, response schemas, and authorisation policy in the
   application. Derive actor identity from the selected guard.
4. Map each HTTP action to a public service operation. Keep account writes in package transactions,
   use `trx` for related application writes, and move durable notification delivery to an
   application-owned worker.
5. Exercise the enabled lifecycle against the installed package and selected database. Keep the
   frontend, public origins, mail transport, and deployment configuration in application scope.
   For managed setup, the command resolves selected mail-origin values from explicit `--env=NAME=value`
   overrides first, then from the selected AdonisJS environment-file paths, and validates those
   direct assignments. It reads only the selected origin values; it does not load the application's
   full runtime environment. Values in a selected environment file do not need to be passed separately.
   A remaining origin diagnostic means a selected value was missing, invalid, or insecure.

### Developer evaluation protocol

Run an initial service walkthrough in M1 and refine it with the documented reference applications
in M2. Use those findings to refine onboarding targets and record this protocol by the end of M2,
before M3 starts. Keep the task set, success rule, and failure treatment below fixed before M3 so
criteria are not selected retrospectively for the final managed-backend evaluation.

The preferred final evaluation uses three to five developers, including at least one developer new
to AdonisJS and one familiar with it. Permitted guidance is the published documentation only; do not
provide author or maintainer implementation help or rely on undocumented application code to
complete a task. The product owner is accountable for the evaluation and success criteria; the
technical maintainer validates that the tasks are feasible against the supported application.

If those participants are unavailable for this run, the product owner has approved a documented
technical walkthrough as the fallback. It uses the same four tasks:

1. Configure a supported conventional AdonisJS application using the published documentation.
2. Explain the setup changes and the responsibilities that remain with the application.
3. Exercise the enabled account lifecycle through the application's routes.
4. Replace one endpoint while preserving the other enabled routes.

For both evaluation modes, the permitted written guidance is the published documentation, including
the maintained reference application. No author or maintainer implementation help, source inspection
as a substitute for missing documentation, or undocumented application code may supply a task step.
Normal framework, package, database, and mail tooling may be used to perform the documented steps.
Mark a task complete only when the evaluator performs it successfully under these rules; otherwise
record it as blocked or failed. Record the candidate revision, runtime, database, guard
configuration, permitted guidance and assistance, steps, observed outcomes, errors, and named
limitations. Record every instance of assistance outside the permitted published documentation,
including source inspection and author or maintainer help, and name every affected task; a task that
needed such assistance is failed even if the assisted attempt later completed. For a blocking
failure, record the exact failure and documentation or contract gap, fix the candidate or state the
limitation, then rerun the affected task against the corrected candidate. An unresolved failure
remains a failure; do not count observation alone as success or select new criteria after seeing the
result. Each unresolved limitation requires explicit product-owner acceptance before release, and
that acceptance does not relabel a failed task as passed.

Record package setup time separately from provider credential acquisition, mail-service
configuration, and frontend work. Do not convert an untested duration into a product guarantee.
For the technical fallback, state explicitly that human-participant validation was not performed;
do not claim human usability results, participant task-success measurements, or time guarantees
from the walkthrough. No telemetry or
remote reporting is required. Retain only the local walkthrough record needed to support the
release decision.
