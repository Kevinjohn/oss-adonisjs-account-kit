# Account API example

A complete AdonisJS 7 API app that uses Account Kit from its own controllers. Copy from it when
you wire Account Kit into your app; the [usage guide](../../docs/guide/usage.md) points here for the
full picture.

For a single supported API-starter journey with one namespace and the opaque `api` guard, begin
with [Build one account API](../../docs/guide/core-api.md). This example also has optional
invitation and social integrations. Its notification capture and sample outbox are
demo/test fixtures; the copy row below states their limits.

The supported starting point is the pinned official AdonisJS API starter at
[`adonisjs/starter-kits` revision `46d235932e3eb6472a16b740fa0b47b5f69fc6fc`](https://github.com/adonisjs/starter-kits/tree/46d235932e3eb6472a16b740fa0b47b5f69fc6fc/api).
The API guide describes the minimal supported path; this reference app also contains optional
integrations that are not prerequisites.

## What to copy

| You want                                                                               | Look at                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The config                                                                             | [`config/account_kit.ts`](config/account_kit.ts)                                                                                                                                                                                                                                                             |
| Routes and middleware placement                                                        | [`start/routes.ts`](start/routes.ts), [`start/kernel.ts`](start/kernel.ts)                                                                                                                                                                                                                                   |
| Controllers for each flow                                                              | [`app/controllers/`](app/controllers)                                                                                                                                                                                                                                                                        |
| Request validation                                                                     | [`app/validators/`](app/validators)                                                                                                                                                                                                                                                                          |
| Mapping errors to HTTP responses                                                       | [`app/exceptions/handler.ts`](app/exceptions/handler.ts)                                                                                                                                                                                                                                                     |
| Session and token guard adapters                                                       | [`app/services/account_kit_guards.ts`](app/services/account_kit_guards.ts)                                                                                                                                                                                                                                   |
| **Demo/test only — do not copy for production:** captured mail, dispatcher, and outbox | [`app/services/account_kit_notifications.ts`](app/services/account_kit_notifications.ts), [`app/services/account_kit_outbox.ts`](app/services/account_kit_outbox.ts), [`database/migrations/1800000000001_create_notifications_outbox.ts`](database/migrations/1800000000001_create_notifications_outbox.ts) |
| Signing out old credentials                                                            | [`app/middleware/account_access_middleware.ts`](app/middleware/account_access_middleware.ts)                                                                                                                                                                                                                 |
| HTTP tests                                                                             | The exact per-flow suites are listed below.                                                                                                                                                                                                                                                                  |

These deterministic fixtures keep receiver idempotency in memory, stop at the first failed row,
and have no backoff or safe concurrent claims. Use [notification guidance](../../docs/guide/notifications.md)
for production mail and workers.

## Run it

For the available GitHub release archive, follow the [root install instructions](../../README.md#install).
npm publication is still pending. The contributor path below builds the current checkout and
does not establish a released-package install.

Use Node.js 24 (24.11.1 or later) and the pnpm version pinned in the root `package.json`. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pack --out examples/api/vendor/kevinjohn-adonisjs-account-kit.tgz
cd examples/api
pnpm install
cp .env.example .env
node ace generate:key
node ace codegen
```

Run `node ace migration:run`, then start the server with `pnpm dev`. The example uses the default
`users` table with integer IDs; see [Schema](#schema) for other shapes.

The API listens at <http://localhost:3333>; `GET /` returns `{"hello":"world"}`. The `.env.example`
uses SQLite, and `node ace generate:key` fills the local `APP_KEY`. Its OAuth values are inert
placeholders so the core flow can boot without provider accounts; replace them before using social
sign-in.

### Test both authentication strategies

Run these commands from the example directory with the development server stopped. The HTTP
tests use the loopback address and an in-memory limiter for reproducible throttling.

- Access tokens — `HOST=127.0.0.1 LIMITER_STORE=memory ACCOUNT_KIT_AUTH_STRATEGY=access_tokens pnpm test`
- Sessions — `HOST=127.0.0.1 LIMITER_STORE=memory SESSION_DRIVER=memory pnpm test:session`

Untagged tests run with both strategies. Tag a test or group with `@access_tokens` for bearer
credentials or requests that assume no session CSRF check, or `@session` for browser sessions.
The runner selects the applicable tests before execution and fails if a selected test is skipped.
The repository's `pnpm test:consumer` also exercises both strategies in the fresh API example.

### Updating from the bundled admission example

If you ran the admission migration in the v0.10.0 example, start this version of the example
with a fresh database. The old database records a migration file that this example no longer
ships, so use a v0.10.0 checkout of the example if you need to inspect or roll back that database.

Stop the example before switching databases. For SQLite, move `tmp/db.sqlite3` and any accompanying
`db.sqlite3-wal`, `db.sqlite3-shm` or `db.sqlite3-journal` files into a separate backup directory.
For PostgreSQL, create a new empty database and set `DB_DATABASE` in the example's `.env` to its
name. Run `node ace migration:run` against the fresh database.

These steps apply to this disposable example. In your own application, keep your existing
migration files and admission data when you move to the companion package.

### Schema

The example uses integer user IDs and a `users` table, the defaults `node ace configure
@kevinjohn/adonisjs-account-kit` writes. Its migrations and model are not switchable. For another
table or ID type, start from `node ace add @kevinjohn/adonisjs-account-kit` with `--users-table`
and `--user-id-type` in your own application, as the [custom schema](../../docs/guide/custom-schema.md)
guide shows. The repository's `pnpm test:consumer` runs those variants against a copy of this
example.

In development, the example prints proof links to the server log and keeps its in-memory capture
for tests. This makes the HTTP journey inspectable locally; it does not send email or prove
recipient delivery. The production path deliberately does not print proof links. Use a configured
transport in an application.

For a short HTTP smoke, submit a signup with `email`, `password`, and `passwordConfirmation` to
`POST /api/v1/auth/signup`; `fullName` is optional. A supplied name is trimmed and limited to 255
characters, and missing or blank names are stored as `null`. Copy the verification URL from the server log
and POST it with the chosen password and confirmation. Then POST the credentials to
`/api/v1/auth/login` and use the returned bearer token for `GET /api/v1/account/profile`. The
[core API walkthrough](../../docs/guide/core-api.md) explains the same guard and proof boundaries.

The archive is ignored under `examples/api/vendor/`. The root install supplies the package build
tools. Build and pack from the repository root before installing the example because its local
package dependency points at that archive. Once the example is installed, `pnpm kit:pack` refreshes
the archive after source changes. Run `pnpm install` again in the example after each re-pack to
install the new archive and update its integrity entry; this refresh install cannot use
`--frozen-lockfile`. Keep the generated archive out of Git.

## Copy maps

The source directory is `examples/api/`; each source path below maps to the same destination path
in your app. The core path uses the starter's opaque `api` guard and one `/api/v1` namespace, as
in [Build one account API](../../docs/guide/core-api.md). Each flow needs the shared foundation
and its listed files. Merge route and kernel entries instead of replacing starter files, and keep
`User.accessTokens` with `auth_access_tokens`. Install package migrations with the configure
command; do not copy the example's package migrations. The core path does not need the optional
session, social, invitation, or outbox integrations.

### Shared API foundation

- `examples/api/config/account_kit.ts` → `config/account_kit.ts`: adapt the selected capabilities,
  Lucid user mapping, `api` access-token config, URLs, and callbacks. Registration fields,
  authorisation, and callback behaviour are application policy. The config imports
  `examples/api/app/services/registration_fields.ts` for registration mapping; copy it or replace
  that helper with your mapping. It also imports application authorisation callbacks, the sample
  notification receiver, and social integration. Remove unused social and test imports, implement callbacks for enabled features (the reference policy is in
  `examples/api/app/services/account_kit_authorization.ts`), and replace sample notifications with
  your application-owned transport as described in
  [notification guidance](../../docs/guide/notifications.md).
- `examples/api/app/services/account_kit_guards.ts` → `app/services/account_kit_guards.ts`: keep
  the `accessTokenGuard` adapter and adapt the User import. Omit its session adapter for this path.
- `examples/api/app/services/auth_strategy.ts` → `app/services/auth_strategy.ts`, and
  `examples/api/app/middleware/auth_middleware.ts` → `app/middleware/auth_middleware.ts`: keep the
  `access_tokens` selection so auth middleware and silent auth resolve `api`; omit the session
  branch from copied routes. The named `auth()` middleware authenticates before protected handlers.
  For this API-only path, adapt `app/services/account_input.ts` to keep the selected `api` guard and
  return its user/token identifiers, but remove its `ctx.session.get('accountKitRevision')` read
  and session branch: it reads the session before checking the strategy. Remove the session adapter
  and session-only password-change branch as well.
- `examples/api/app/exceptions/handler.ts` → `app/exceptions/handler.ts`: merge
  `accountErrorResponse` while preserving the starter's unknown-error handling.
- `examples/api/start/kernel.ts` and `examples/api/start/routes.ts` → the same paths: merge only
  body parsing, Auth initialisation, JSON response handling, proof-response headers, request
  bindings, CORS, named middleware, and selected `/api/v1` route entries. Keep
  `app/middleware/proof_response_headers_middleware.ts`,
  `app/middleware/force_json_response_middleware.ts`, and
  `app/middleware/container_bindings_middleware.ts`; the first two use
  `app/services/http_responses.ts`. Drop session, Shield,
  social-header, and unused silent-auth middleware for the API-only path. The global kernel runs
  before handlers; public proof routes do not use `auth()`.

### Signup, email verification, and login

Required additions: `examples/api/app/controllers/new_account_controller.ts`,
`email_verifications_controller.ts`, and `access_tokens_controller.ts` → the same paths;
`examples/api/app/validators/user.ts`, `account_kit.ts`, `fields.ts`, and `password.ts` →
their matching paths; also copy `app/transformers/user_transformer.ts` and
`app/services/committed_failure_diagnostic.ts`. The controllers import the starter's `User` model,
which remains in the starter. To make this fixture API-only, remove the session branch and
`authStrategy` and `accountKitSessionGuard` imports from `new_account_controller.ts`; remove the
strategy branch from `account_password_controller.ts`. Keep `app/services/last_used_method.ts` for
the signed preference cookie, or remove its `rememberLastUsedMethod` calls from signup and login.
Signup, login, and proof
GET/POST verification routes are public under `/api/v1/auth`; the resend route
`POST /api/v1/account/email-verification/send` is protected by `auth()` then `accountAccess()`.
Copy `app/middleware/account_access_middleware.ts` and `app/services/account_input.ts` for that
route, applying the API-only adaptation above. `email_verifications_controller.ts` uses
`app/services/http_responses.ts` for proof headers/errors. Adapt
registration field mapping, availability, validators, and response language. Verify with
[`account_signup_login.spec.ts`](tests/functional/account_signup_login.spec.ts) and
[`account_email_verification.spec.ts`](tests/functional/account_email_verification.spec.ts).

### Password reset

Required additions: `examples/api/app/controllers/password_resets_controller.ts` and
`examples/api/app/validators/account_kit.ts` → the same paths; its import closure also needs
`app/validators/fields.ts` and `app/validators/password.ts`. Copy
`app/services/http_responses.ts` and
`app/services/committed_failure_diagnostic.ts`; merge the reset routes from
`examples/api/start/routes.ts`. The request, inspect, and completion handlers are public routes
without account auth. Body parsing runs before each handler; the global
`proof_response_headers_middleware` adds privacy headers to inspect and completion token paths.
Keep the generic request acknowledgement and adapt validators to your policy. Verify with
[`account_password_reset.spec.ts`](tests/functional/account_password_reset.spec.ts).

### Protected profile and password change

Required additions: `examples/api/app/controllers/profile_controller.ts` and
`account_password_controller.ts` → the same paths; `examples/api/app/services/account_input.ts` →
the same path; adapt it for the API-only guard by removing the session read and branch noted above.
Retain `app/services/auth_strategy.ts` with its fixed `access_tokens` selection for the shared auth
middleware, silent-auth middleware, and `account_input`; remove the session-only branch in
`account_password_controller.ts`. Copy `app/middleware/account_access_middleware.ts`,
`active_account_middleware.ts`, and `app/services/committed_failure_diagnostic.ts`; the account
route group's `auth()` runs first, then profile uses `accountAccess()` while password change uses
`activeAccount()`. Both middleware files depend on `account_input.ts`. Both controllers import
`app/validators/account_kit.ts`; its closure includes `app/validators/fields.ts` and
`app/validators/password.ts`. Adapt the profile allowlist and password rules. Verify with
[`account_profile_email.spec.ts`](tests/functional/account_profile_email.spec.ts) and
[`account_password_change.spec.ts`](tests/functional/account_password_change.spec.ts).

### Owner-managed invitations

Copy the [invitation controller](app/controllers/invitations_controller.ts), its validators, and
the invitation routes in [`start/routes.ts`](start/routes.ts). The account routes authenticate the
caller and require an active account. The [authorisation callbacks](app/services/account_kit_authorization.ts)
check the owner role, and the send controller also requires the `invitations:create` ability for
bearer tokens. Adapt the example's [role-assignment migration](database/migrations/1791906000000_create_role_assignments.ts)
to your application's role storage.

The public link is accepted at `POST /api/v1/auth/invitations/:token`. The example requires
`password` and `passwordConfirmation` and accepts an optional `fullName`. Its
`onInvitationAccepted` callback grants the invited role in the acceptance transaction. A verified
social signup may also consume a matching invitation. See the [social invitation scenario map](../../docs/guide/social-authentication.md#signing-in-with-the-invited-address).
The [invitation suite](tests/functional/account_invitations.spec.ts) exercises the owner check,
role assignment, resend, and revocation.

### Reports route for active accounts

`GET /api/v1/reports` uses `auth()` followed by `activeAccount()` from the
[route configuration](start/routes.ts). An unclaimed account can reach its profile while it
awaits activation. The reports route requires an active account, including an active account
whose address is still unconfirmed. See the [active-account recipe](../../docs/recipes/verified-email-route.md).

## How the example works

Before adapting these routes, configure trusted proxy addresses so `request.ip()` cannot be spoofed.
Login counts failed attempts only: ten per client and five per client plus normalised email per
minute, with a 20-minute identity block. Limiter keys are HMACs derived from `APP_KEY` and do not
persist email addresses or client IPs. The password reset limiter also uses `request.ip()` as its
client key. Keep `APP_URL` on HTTPS in production so generated links are secure. Set
`ACCOUNT_KIT_AUTH_STRATEGY=session` to use the existing `web` guard, a server-side session store,
CSRF bootstrap, and HTTP-only browser cookies; the default uses the existing `api` bearer-token
guard. The cookie session store is rejected because it cannot invalidate a replayed cookie on
logout. See [authentication integration](../../docs/guide/authentication.md) for setup, route protection,
revocation, and client handling, and [token API reference](../../docs/reference/token-reference.md) for bearer requests, proof
confirmation, error formats, and log redaction. The example permits a limited inactive credential to correct an
unconfirmed email, while `ActiveAccountMiddleware` rejects the unclaimed account on protected routes. Bearer tokens
must have the `invitations:create` ability before the invitation-send controller acts.
The [session reference](../../docs/reference/session-reference.md) gives the browser bootstrap, cookie, logout, and application-route
revocation walkthrough.

The credential-notice outbox stores password-reset and password-change operation IDs, kinds, and
recipient addresses; it does not store passwords or bearer tokens. In token mode, package credential
changes delete API tokens transactionally; in session mode they advance the session revision. In
this example, the old-address email-change security
notice remains best-effort post-commit; an application that needs durable delivery must persist the
previous recipient transactionally in its own outbox recipe.

The sample dispatcher leaves failed rows pending and stops at the first failed row, so later rows
wait for another run. A production worker needs per-row failure handling and backoff. The dispatcher
uses `operationId` as an idempotency key, while its captured transport keeps delivered IDs in memory
only to simulate an idempotent external receiver during the crash-and-retry test. A production
receiver must persist idempotency keys across restarts, and its worker must coordinate concurrent
claims (for example with row locking or a lease); the in-memory set and sample dispatcher do not
provide those production guarantees.

## Social sign-in

The [social reference](../../docs/reference/social-reference.md) connects Google and GitHub through Ally and
the package's social services. It includes application-owned routes for browser sessions and token
clients, a deterministic provider fixture for the functional suite, and the live-provider smoke
procedure. Set provider credentials and the exact OAuth callback URI before a live check.

## Test harness

This is the application-owned AdonisJS 7 API example used by the packed-consumer gate. It includes
routes, validation, central error mapping, a maintained lazy Lucid user adapter, captured
notifications, migrations, and HTTP flow tests. The test harness copies this fixture outside the
repository, inserts the exact candidate tarball as its `@kevinjohn/adonisjs-account-kit` dependency, runs the
package configure command, and tests the installed package. It never resolves the repository source
or reuses this checkout's `node_modules`.

Use the repository's `test:consumer` script to run it. Each PostgreSQL run creates its own
database on the configured server and drops it afterwards.
The `compatibility/` folder is an input for this harness, not part of the application: it is a
separate minimum-version consumer.

## Checks and evidence

| Implemented                                                                                                                                              | Automated HTTP                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Browser                                          | Manual checks and limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signup, verification, login, reset, password and profile settings, bearer revocation, and optional API integrations are implemented in this application. | Named functional suites: [signup/login](tests/functional/account_signup_login.spec.ts), [email verification](tests/functional/account_email_verification.spec.ts), [password reset](tests/functional/account_password_reset.spec.ts), [password change](tests/functional/account_password_change.spec.ts), [profile/email](tests/functional/account_profile_email.spec.ts), and [bearer revocation](tests/functional/bearer_revocation.spec.ts). The [API-monorepo assessment](https://github.com/Kevinjohn/oss-adonisjs-account-kit/issues/640#issuecomment-6349469115) found the pinned backend can reuse the same API guard, login and protected routes; its P1 clean backend baseline passed 1/1 in 98 ms (guest profile 401, signup/login 200, bearer profile 200). The frontend is empty; use the backend working directory and an app-owned frontend origin. No additional permanent app is needed. | None claimed; the API example has no browser UI. | Reset P3: [fresh API recipe record](../../docs/recipes/password-reset-existing-login.md#clean-application-check), default and supplied archive each 1/1; the revision/token-deletion mutation failed at protected-profile 401 (received 200), then restoration passed 1/1. Invitations P3: [fresh recipe record](../../docs/recipes/invitations-existing-app.md#clean-application-check), P6 1/1; owner-policy mutation failed (received 201 instead of 403), then restoration passed 1/1. Both P3 runs use local SQLite and callback capture; they add no PostgreSQL coverage and make no browser, viewport, keyboard or recipient-delivery claim. See the [acceptance guide](../../docs/guide/example-acceptance.md) for separate package-consumer evidence. |

## Shared acceptance criteria

See the [example account journey acceptance guide](../../docs/guide/example-acceptance.md) for
the common baseline, application-policy differences, recorded coverage and remaining gaps.
