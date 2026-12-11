# Operations

How to deploy, prune, act as an operator, rotate secrets and redact diagnostics. The
[production requirements](../reference/production-requirements.md) list the supported versions,
stores and limiter budgets; [production boundaries](production-boundaries.md) explain what the
package guarantees about readiness, delivery and revocation.

## Run in production

### Production checklist

- Configure trusted proxies before passing `request.ip()` as `clientKey`.
- Store email addresses trimmed and lowercase, with a single-column unique index.
- Keep `APP_KEY` identical on every instance that shares a limiter store.
- Do not wrap Account Kit calls in your own transaction; each operation owns its transaction and
  passes `trx` to your callbacks. See [transactions and callbacks](usage.md#transactions-and-callbacks).
- On SQLite, enable foreign keys on every connection.
- Schedule `node ace account-kit:prune` (or `kit.maintenance.pruneWithStatus`) to delete expired
  proofs, browser sign-ins and, with access-token authentication, expired access tokens.
- Keep proof links out of access logs and analytics.

Doctor checks the backend origin used by guided action URLs and the `APP_URL` setting in
conventional installations, flags the per-process `memory` limiter store in production, verifies
that MySQL sessions use UTC (`+00:00`) `time_zone`, and verifies `encryption.blindIndex` support
when managed session magic-link routes are mounted. If the configured users table is missing, check
the mapping and restore the table or apply the application's own users migration before applying
package migrations.

With access-token authentication, doctor checks the configured token table even when account
export and deletion are disabled. If it is missing, apply the application's Auth migration as
well as Account Kit migrations.

### Deployment prerequisites

Before serving traffic, apply and verify the generated migrations, configure the database and
limiter stores, complete every enabled notification callback, and verify generated URLs use the
public HTTPS origin. In a multi-instance deployment, instances must share the same account database,
limiter store, limiter secret and namespace, and (when using sessions) server-side session store.
Keep application configuration and provider credentials consistent during a deployment.
Take a recoverable database backup before migration and verify the restore procedure; migration
`down()` methods may not restore migrated data. Prefer forward recovery; to go back, restore that
backup instead of running `down()`.

Review the final physical user table shown in setup's preview, whether explicitly chosen or the
selected default, against the effective model and generated migration target before migration.
Setup's automatic Lucid model inspection is static and conservative; custom class metadata or other
dynamic initialisation needs manual reconciliation because inspection cannot certify model metadata
produced at application boot. See [how setup works](how-setup-works.md) for the supported model shapes.

Run `node ace account-kit:setup --check --production` as a source preflight while the parser and
application configuration are available. It inspects TypeScript without executing application
configuration and resolves only the selected `DB_CONNECTION` and `SESSION_DRIVER` from process
environment and application environment files. It cannot prove which settings a compiled deployment
will use, that migrations ran, or that external services and callbacks work. Unsupported dynamic
expressions, interpolation, linked or ambiguous environment files, and unresolved selections need
manual reconciliation. An unknown or unsupported selected database is a blocking setup diagnostic;
resolve the actual default SQLite, PostgreSQL 16 or MySQL 8.4 client before applying setup. Confirm the actual
deployed database and session store, applied migrations,
runtime route graph, callbacks, and selected workflows independently before production readiness.

For the session guard, configure AdonisJS Shield with `csrf.enabled` resolving to `true` at runtime.
The conventional example enables it when `ACCOUNT_KIT_AUTH_STRATEGY=session`; a setup preview can
flag conditional or dynamic Shield configuration for manual verification. The middleware chain
must run BodyParser, session, Shield, then auth. A session client fetches the managed CSRF bootstrap
endpoint only after the managed route mount is active. While
`authentication.applicationRouteRevocation` is false, use an application-owned CSRF bootstrap route
as described in the [revocation bootstrap procedure](setup.md#prove-revocation-before-route-activation);
keep an application-owned replacement when `auth.csrf` is excluded. Retain the session cookie and
send the returned token in `x-csrf-token` on state-changing requests. Managed session handlers fail
closed if Shield has not established CSRF state. JSON responses and CORS policy do not replace CSRF
protection. Confirm this against the running production configuration, including TLS termination and
secure cookies. Setup places `account_kit_proof_headers_middleware` first in `server.use`, before
BodyParser or other middleware that can terminate a proof request; retain that order. An excluded or
application-owned proof route needs equivalent early response headers, including on parser and CSRF
failures.

Managed routes default `verificationRequired` to `true`. Routes marked `active` then reject inactive
accounts. Setup generates `ManagedAccountMiddleware` for application-owned protected routes with
its `active` option matching `verificationRequired` (true by default). Keep that middleware on
every route that requires active accounts or credential-revision checks. If
`verificationRequired` is deliberately disabled, use the same `active` setting on managed and
application-owned routes. A route that omits the middleware is outside those package guarantees.

Leave `authentication.applicationRouteRevocation` false for the first apply. Setup generates the
guard and account-access middleware with an inert `start/account_kit_routes.ts`; no managed routes
are mounted and the endpoint inventory is empty. Review and run the generated migrations, attach the
middleware to a temporary application-owned protected route, then follow the [revocation bootstrap
procedure](setup.md#prove-revocation-before-route-activation). It uses the public Account Kit login
through the generated guard: native guard login or `loginAs` alone does not enrol the package
credential revision. Use the public revocation operation for the selected capability: change the
password when `emailPasswordManagement` is selected, complete a delivered reset when only
`passwordReset` is selected, or restrict and then restore the account when authentication alone is
selected. For the restriction path, require a fresh credential to succeed after restoration and the
original credential to receive 401; denial only while the account remains restricted does not prove
revocation. For every path, first verify the original credential succeeds and then verify that same
credential is denied after the change. Register the generated access-middleware class from
`app/middleware/account_kit_access_middleware.ts` in the `start/kernel.ts` named map and apply its
`handle` implementation to the route. Remove or secure the temporary test route before production.
Only after this check set `authentication.applicationRouteRevocation` to true and rerun setup to
activate the managed route mount. File generation or a successful
typecheck does not prove runtime revocation. Setup does not ingest runtime results and always reports
`workflowVerified` as false; record the operator's workflow evidence separately.

With Mail's default in-memory messenger, a later transport failure emits `queued:mail:error` after
the account operation has returned. Subscribe to that event or the application's transport logs and
record a private, redacted failure; do not treat queue acceptance as successful recipient delivery.

### Expired-row pruning

The explicit `account-kit:prune` Ace command removes expired password reset, invitation,
email-verification (activation and email change), social transaction, sensitive-action proof,
social handoff-code, sign-in link, session sign-in and (when `authentication.strategy` is
`'access_tokens'`) expired access-token rows scoped to `authentication.tokenType` in bounded
batches. Schedule the command through the application’s maintenance mechanism, or call
`kit.maintenance.pruneWithStatus` from a scheduled job that needs per-table scan completeness.
Defaults are 100 rows per batch and at most 100 batches; each setting accepts a value from 1
through 1000. Use the command's dry-run option to estimate eligible rows before deletion. A daily
run is a reasonable starting schedule if expired proofs should be removed. Tune frequency and batch
limits to retention and database load.

```sh
pnpm exec node ace account-kit:prune --dry-run
pnpm exec node ace account-kit:prune
```

The command captures one expiry cutoff for the run, selects IDs in bounded batches, and rechecks
that each row is still expired at deletion time. Output shows rows deleted (or rows eligible in
dry-run mode). It marks an unfinished scan as `partial` and a table it did not reach as
`Not scanned`. It checks each proof and browser sign-in table selected for pruning, plus the
configured access-token table when access-token authentication is enabled. Missing tables are
marked `Table missing` and skipped; other tables are still pruned. A plain zero means the scan for
that table completed without finding rows to count.
The `socialIdentities` count remains available in the service result and command output and is
always zero. An unclaimed social account keeps its original provider association, including the
provider subject and stored profile fields (email and verification flag, name, nickname and avatar
URL), after the activation proof expires. Signing in again with that exact provider and subject
requests a fresh activation email. Joint confirmation confirms the association. An email and
password claim, credential cleanup or account deletion can remove the pending association.

Pruning leaves users, live and non-expiring access tokens, access tokens of other types, web
sessions, team memberships and application-owned records in place. If a run reaches its batch cap,
consider the database load before raising the cap.

Each invocation starts with recovery tokens again; rotation does not carry across runs. If an
operator lowers the batch budget while earlier tables have a continuous backlog, later tables can
receive no turn on every scheduled run. Keep `maxBatches` at least nine (one batch per scanned
table, including access tokens) for sustained-load schedules. The default is 100. This gives every
nonempty table a turn, but a schedule still needs enough total throughput to keep up with arriving
expired rows.

Run `pnpm exec node ace account-kit:prune --help` in the configured application to see the
installed command options.

### Login-method retirement inventory

`node ace account-kit:retirement-impact` counts accounts affected by a proposed retirement.

| Flag                                                    | Behaviour                                                                                                                                                                    |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--keep-password-login`                                 | Password login remains enabled after the change. Omit to treat password login as retired.                                                                                    |
| `--keep-magic-link-login`, `--no-keep-magic-link-login` | Whether magic-link login remains enabled after the change. Omit to follow the password-login policy. `account-kit:setup` always passes this flag from the selected features. |
| `--providers=<list\|none>`                              | Comma-separated provider names remaining after the change, or `none` to retire all of them. Omit to keep the configured providers. Empty lists are rejected.                 |
| `--quiet`                                               | Return the structured result without printing it.                                                                                                                            |
| `--only-when-retiring`                                  | Requires `--quiet`. Skip account enumeration if the proposal keeps every current login method.                                                                               |

### Operator commands

Two booted Ace commands let someone with shell access act without the HTTP surface, for example to
bootstrap the first administrator or help a locked-out user. They run in operator context: no actor
authorisation callback and no rate limit applies, so never expose the underlying
`kit.operator` services to an HTTP request. Each command still requires its capability
(`invitations` or `passwordReset`) and the configured URL and notification callbacks.

```sh
pnpm exec node ace account-kit:invite admin@example.com --role=admin
pnpm exec node ace account-kit:invite admin@example.com --role=admin --print
pnpm exec node ace account-kit:reset-link person@example.com
pnpm exec node ace account-kit:reset-link person@example.com --print
```

By default the link is emailed through the configured `notify` callback. `--print` prints it
instead and sends nothing; the link is never both sent and printed. Each command writes one JSON
result line to stdout when the operation returns a result. It includes `result`, identifiers,
`expiresAt` for invitations and `url` with `--print`. Warnings and errors go to stderr, so stdout
can be piped. Share printed links only over a trusted channel because they are bearer secrets.
A thrown runtime failure leaves the original error on Ace's `command.error`, exits nonzero and
prints one safe diagnostic to stderr.

- `account-kit:invite` replaces any invitation already issued for the address and scope
  (`--scope`, unscoped by default), so rerunning it with the same scope after a lost link works. The invitation has no inviter (`inviterId` is `null`). It refuses an
  address that already has an account. The role becomes the invitation role; assign application
  roles in `onInvitationAccepted`, as for any invitation. See the
  [invitation input rules](account-operations.md#invitation-input-rules) for role and scope bounds.
- `account-kit:reset-link` reports an unknown address (`E_ACCOUNT_KIT_USER_NOT_FOUND`) instead of
  answering generically, and skips the timing floor. It replaces the account's live reset link and
  runs `onPasswordResetIssuedTransaction`. It builds the URL after finding the account and before
  replacing its proof; a URL-builder failure in either print or send mode leaves the prior link
  usable. Completing a reset activates an account that has not verified its email; the command
  warns when that applies.

If the row commits but a follow-up (delivery or `onLifecycleEvent`) fails, the command still prints
the committed result, including the link with `--print`, adds a `fault` with the error name and
message, and exits with status 1. The error on stderr uses `E_ACCOUNT_KIT_DELIVERY` for a delivery
failure or `E_ACCOUNT_KIT_POST_COMMIT` for a failed follow-up. A result of `sent` selects the email
delivery path. Check `fault` before assuming delivery succeeded. Lifecycle events from these
commands carry `source: 'operator'`.

For an unscoped invitation, trusted integrations can pass
`onIssuedTransaction: async (invitation, trx) => { ... }` in `kit.operator.invite` and omit
`scope` or pass `null`. A non-null scope with the hook is rejected. Account Kit replaces the
invitation and runs the hook in the same transaction. A
throwing hook rolls back both the replacement and any writes through `trx`. Keep the hook limited
to database work because SQLite may retry the transaction. Delivery and lifecycle notifications
run after commit.

#### Leaving out a command

Replace the `./commands` entry in the `commands` array of `adonisrc.ts`
with `defineCommands`, which loads the same commands without the ones you name. It imports the
commands only when Ace first needs them, and throws `E_ACCOUNT_KIT_INVALID_CONFIGURATION` (field
`commands.exclude`) for an unknown or repeated name. `account-kit:setup` runs
`account-kit:retirement-impact` to count the accounts a login retirement would affect; with that
command excluded, setup reports the exclusion and keeps login retirement blocked.

```ts
import { defineCommands } from '@kevinjohn/adonisjs-account-kit/define_commands'

export default defineConfig({
  commands: [defineCommands({ exclude: ['account-kit:reset-link'] })],
})
```

### Secret rotation

Account Kit stores hashes of random, one-use proof tokens; it does not encrypt or sign those proofs
with `APP_KEY`. Preserving the proof rows and schema therefore preserves outstanding proofs through
an upgrade. A change to `tokenSecretLength` affects newly issued token size and is not a key
rotation; coordinate configuration changes across instances and verify generated URLs and clients.

The configured `limiterSecret` derives limiter keys. Rotating it changes every derived key and
effectively resets the corresponding throttling budgets. Rotate it deliberately, keep all instances
on one value, and expect a temporary fresh budget. When `APP_KEY` is also used for AdonisJS session
or encryption cookies, follow the application's key-rotation procedure: that effect belongs to the
application framework and is separate from Account Kit proof validation. Provider client secrets
belong to application/provider configuration. A selected provider marked `approved-pending` has no
production handshake guarantee; handle provider credential rotation only after its separate
integration and verification are complete.

### Recover from committed notification or observer failures

`E_ACCOUNT_KIT_DELIVERY` identifies a committed delivery-only failure. `E_ACCOUNT_KIT_POST_COMMIT`
identifies a failed observer or commit listener and includes the cause of any delivery that also
failed. Both map with `committed: true`.
For example, reset-link delivery and notice-only failures on reset completion or password change
can produce `E_ACCOUNT_KIT_DELIVERY`. An observer or commit-listener failure produces `E_ACCOUNT_KIT_POST_COMMIT`,
including when a notice also fails. Handle either at the operation boundary: record only a redacted operation name
and failure kind, then return that operation's normal success or partial-success response. Do not
repeat a mutation because its follow-up failed. Other package-defined errors extend
`E_ACCOUNT_KIT`; database and application callback errors may propagate unchanged and should
continue through normal application reporting.

The API example's `account_kit_outbox` stores password-reset-completion and password-change notices
only. It does not persist password-reset link-provision delivery. Its notice rows have retry state
and an operation ID; signup verification, invitations, email changes and other notifications do
not create outbox rows. A failed reset-link delivery receives the same generic acknowledgement as
any reset request; the person can submit another generic password-reset request to get a new link.
Do not direct operators to inspect the outbox for reset-link delivery or imply that it preserves
that delivery intent. Add application-owned durable delivery where other notices need retries.

For a committed signup failure, first check that the account exists. The person can sign in with
the password they chose to obtain the limited inactive-account access, then request another
verification link. If they cannot sign in, use the generic password-reset route; it can recover
access without revealing whether an address is registered. Do not repeat signup, which would hit
the duplicate-email path.

For a failed invitation-send follow-up, check whether the invitation is still pending, find it in
the invitation list and resend that invitation. For a failed invitation-acceptance follow-up, check
whether acceptance committed: the invitation may already be consumed and its account created. Have
that person sign in or use password reset; do not repeat acceptance or create another invitation
as a substitute for checking the result. Keep reset and resend responses generic wherever the
public flow hides account or invitation state.

### Diagnostics and redaction

Proof links contain bearer credentials. The default puts the token in a fragment; redact that
fragment wherever frontend telemetry or error reporting records the full URL. Applications that
choose path placement must also redact it from request paths at the proxy, access logger and
other reporting boundaries.
Do not log passwords, full bearer or action tokens, provider secrets, raw provider profiles, or
unnecessary personal data. AdonisJS Mail's `mail:queueing` and `mail:queued` event payloads can
include rendered message bodies and proof links; do not log those payloads wholesale. Record only
allowlisted, redacted diagnostic fields such as message kind, transport outcome, and an application
correlation ID. A correlation ID is diagnostic data, never authentication material. See
[notifications](notifications.md) for exact delivery failure behaviour.

## Files and migrations

This operational guide adds no generated application files. Configure continues to create or
preserve application-owned configuration and migration files; review their contents and the
application's worker, mail, limiter, session, and revocation setup.

## Before deployment

Use the deployment and rotation procedures above in a staging environment first. Verify a throttled
request, an outstanding proof, a credential change, the selected session/token revocation behaviour,
and scheduled pruning using the application's real stores and callbacks. Add alerts and retry policy
to any application-owned notification dispatcher.
