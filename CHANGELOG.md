# Changelog

## 0.19.0 - 2027-01-01

### Added

- Add `kit.users.findByIds(ids, trx?)`, which reads several accounts as a `Map` keyed by the ids
  passed in. The Lucid, SQL, Drizzle and Prisma adapters implement the new optional
  `UsersAdapter.findByIds` in one query per 500 ids, plus one for each missing id that is not a
  plain integer of up to 15 digits. A custom adapter without it keeps working
  through `findById`, and `usersAdapterContract` checks it when present.
- Accept `{ deliver: 'manual' }` as the second argument of `invitations.send` and
  `invitations.resend` to return `{ invitation, url }` instead of emailing the link. Default calls
  still return only the `Invitation`, and managed HTTP endpoints never return the link. Any other
  second argument is now refused, so `inputs.map(kit.invitations.send)` needs an arrow function.

## 0.18.3 - 2026-12-31

### Changed

- Clarify the 12 setup migrations, invitation scopes and account recovery flows.
- Check starter recipes, consumer schemas and demo templates against the current starters.
  Test with Lucid Soft Delete 0.9.8.

## 0.18.2 - 2026-12-29

- Move setup helpers used only by tests out of package sources. Remove unused example code
  and styles, and test against Lucid Soft Delete 0.9.7. Public entry points are unchanged.

## 0.18.1 - 2026-12-27

- Move the guides and generated API reference to Astro Starlight. The documentation build checks
  local links, assets and heading anchors in the downloadable site.
- Fix PostgreSQL and MySQL deadlocks when `onInvitationAccepted` locks the inviter while the
  inviter resends or revokes the invitation, deletes their account, or makes another change that
  locks the same rows. Every acceptance now locks the inviters it finds first. Someone who first
  invites the address while the acceptance runs may not be among them.
- Refuse a social sign-in when its identity is linked or unlinked while the sign-in is running.
  Starting the sign-in again works.

## 0.18.0 - 2026-12-26

### Added

- Return `scope` from `invitations.inspect` (and the managed `auth.invitation.inspect` endpoint
  and OpenAPI schema) alongside `email` and `role`.
- Accept optional `scope?: string | null` on `invitations.resend` and `invitations.revoke` to
  require the invitation to belong to that scope (`E_ACCOUNT_KIT_INVITATION_NOT_FOUND` on mismatch,
  before running `authorize.manageInvitation`).

### Changed

- The `invitations.inspect` result type and the managed `auth.invitation.inspect` response schema now
  require `scope`. Update test doubles and strict generated clients that expect only `email` and
  `role`.

## 0.17.6 - 2026-12-24

- Require Node.js 24.11.1 or later.
- Test account deletion with Lucid Soft Delete 0.9.6.
- State the exact Node.js floor in the setup, example and contributor guides.
- Stop shipping `SECURITY.md` in the archive. The security policy is now at `.github/SECURITY.md` in the repository.

## 0.17.5 - 2026-12-17

- Load common-password tables on first use and reuse the migration renderer within each setup plan.
- Limit declaration builds to package sources and refresh development tooling.
- Test account deletion with Lucid Soft Delete 0.9.5 and mail integration with AdonisJS Mail 10.4.1.

## 0.17.4 - 2026-12-11

### Changed

- Test permanent account deletion and retirement visibility against Lucid Soft Delete 0.9.3.
- Verify the packed package in SQLite and PostgreSQL consumer apps at the supported peer floor
  and with the latest supported peers.
- Document six existing browser and operator journeys in the user-story catalogue.

## 0.17.3 - 2026-12-09

This patch adds an opt-in stale browser session middleware and lets `account-kit:setup` read more `config/auth.ts` shapes. See the [v0.17.2 to v0.17.3 comparison](https://github.com/Kevinjohn/oss-adonisjs-account-kit/compare/v0.17.2...v0.17.3).

### Added

- `@kevinjohn/adonisjs-account-kit/middleware/stale_browser_session`: opt-in router middleware that
  revokes a browser sign-in the configured `accountKitSessionGuard` rejects and clears its session.
  Account Kit does not register it.

### Fixed

- `account-kit:setup` recognises `accountKitSessionGuard` and guards or providers bound to a
  top-level `const` in `config/auth.ts`. A provider imported from another module is reported as an
  action to verify its model, not as a blocking error.

## 0.17.2 - 2026-12-07

This patch updates the development toolchain after published `0.17.1`. See the [v0.17.1 to v0.17.2 comparison](https://github.com/Kevinjohn/oss-adonisjs-account-kit/compare/v0.17.1...v0.17.2).

### Changed

- Update the development dependency ranges from tsdown `^0.23.4` to `^0.23.7` and ts-exec `^1.5.1` to `^1.5.2` (the lockfile resolves tsdown 0.23.8 and updates its build toolchain). The package version and README release links now target `0.17.2`; runtime source and published peer ranges are unchanged.

## 0.17.1 - 2026-12-07

- Development only: test scripts set their environment variables with a plain shell prefix, and the
  `cross-env` dev dependency is removed. The build copies the stub templates with the `tsdown`
  `copy` option, and the `copyfiles` dev dependency is removed. The published package is
  unchanged.

## 0.17.0 - 2026-12-06

This release adds confirm-only email verification and passwordless email-first signup, takes one-time proof tokens out of URL paths, and closes a broad audit of sessions, transactions, setup and the managed HTTP layer.

### Upgrading from 0.16.0

- **Managed proof routes moved.** Every managed one-time proof endpoint is now `POST .../inspect` plus `POST .../complete` (or `.../accept`) with `{ token }` in the JSON body. Update front ends that call `GET/POST .../:token`.
- **Action links use a fragment.** `createActionUrls` now builds `<destination>#token=<token>`. Read the token from `location.hash`, or set `tokenPlacement: 'path'` for server-rendered landing routes.
- **Error contract changes.** `authentication.changeRestriction` throws `E_ACCOUNT_KIT_USER_NOT_FOUND` (404) for an unknown user; `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` reports the code `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED`; `E_ACCOUNT_KIT_CAPABILITY_DISABLED` no longer extends `E_ACCOUNT_KIT`.
- **Stricter boot.** The application refuses to boot when `createActionUrls` lacks a destination an enabled capability needs, or when `authentication.canAccess` is present but `undefined`.
- **Idle expiry applies to existing sign-ins.** With `sessionManagement.idleExpiry` set, browser sign-ins idle longer than the limit end on upgrade.
- **Re-run setup.** Preview with `node ace account-kit:setup`, then write with `node ace account-kit:setup --apply` so setup-owned files get ownership markers and the updated `config/session.ts` guard. Then run `node ace account-kit:doctor`, which now fails on more unsafe configurations.

### Added

- Add `emailVerification.completionMode` (`'set-password' | 'confirm-only'`, default `'set-password'`) and the `EmailVerificationCompletionMode` type. In `'confirm-only'` mode, completing email verification confirms the address, matches pending invitations and emits `verification.completed` without changing the password or revoking sessions; supplying a password is rejected with `E_ACCOUNT_KIT_INVALID_INPUT` without consuming the token.
- Allow passwordless email-first signup: in the default `'set-password'` mode, `registration.register(...)` and managed `auth.signup` (with a custom `extensions.registration.validate`) accept an omitted `password`, create an inactive account and answer `{ registered: true, authenticated: false }`; the password is set on verification.
- `account-kit:setup` asks for the email verification completion mode when `emailVerification` is selected, saves it as `policy.emailVerificationCompletionMode`, and writes it to the generated `config/account_kit.ts`.
- Add `maintenance.pruneWithStatus(input)` returning `{ counts, scans }` so scheduled jobs can detect capped (`partial` or `unvisited`) or `missing` table scans without going through the Ace command.
- Add expired access-token pruning to `maintenance.prune`, `maintenance.pruneWithStatus` and `account-kit:prune` when `authentication.strategy` is `'access_tokens'`, scoped to `authentication.tokenTable` and `authentication.tokenType` and reported under `PruneCounts.accessTokens`.
- Add tri-state `--keep-magic-link-login` / `--no-keep-magic-link-login` to `account-kit:retirement-impact` (defaults to the password-login policy when omitted). `account-kit:setup` now passes it from the selected features, exposes `currentMagicLinkLogin` on `SetupPlan['retirementImpact']`, and blocks magic-link retirement on `magicLinkLogin.retirement` when active passwordless accounts would lose their only sign-in method or without `--retirement-maintenance-window`.
- Add `E_ACCOUNT_KIT_PROVIDER_CONFIRMATION_REQUIRED`, a subclass of `E_ACCOUNT_KIT_INVALID_INPUT` thrown when confirm-only email verification reaches an account that needs joint provider confirmation. Its code, status and response are unchanged.
- Add a `config` input to `generateManagedOpenApi` that reads the email verification completion mode from the resolved Account Kit config. `account-kit:openapi` passes it. Conflicting `config` and `emailVerificationCompletionMode` values throw `InvalidArgumentsException`.

### Changed

- The account activation email adds "If you did not create this account, you can ignore this message."
- `account-kit:setup` no longer prompts for allowed actions before verification. `policy.unverifiedActions` is deprecated; setup accepts any valid subset and saves all three actions.
- **Breaking:** Move all ten managed one-time proof endpoints (`passwordReset`, `magicLinkLogin`, `emailVerification`, `invitations`, `emailChange`) from `GET/POST .../:token` to `POST .../inspect` and `POST .../complete` (or `POST .../accept`), reading `{ token }` strictly from `request.body()` so bearer proofs never appear in URL paths or query strings (OWASP ASVS V14.2.1). Sibling proof and sensitive-account managed handlers (`auth.oauth.confirmation`, `auth.oauth.registration`, `auth.oauth.token`, `account.socialProof.password`, `account.socialIdentities.unlink`, `account.data.export`, `account.delete`) also validate strictly against `request.body()`. Read-only `*.inspect` routes remain excluded from `202 { committed: true }`, and confirm-only `auth.emailVerification.complete` now requires `{ token }` in its JSON body.
- **Breaking:** `createActionUrls` now defaults to placing one-time tokens in the URL fragment (`<destination>#token=<token>`) via `tokenPlacement?: 'fragment' | 'path'` (default `'fragment'`). Server-rendered landing routes that cannot read fragments may opt into `tokenPlacement: 'path'`. `captureNotifications().tokenFor(...)` reads `#token=...` fragments before query/path fallbacks.
- Normalise `NODE_ENV` case-insensitively in the generated `config/session.ts` memory-store guard so `'prod'` and `'production'` (matching AdonisJS `app.nodeEnvironment`) both reject the memory store. Setup still recognises unedited, unmarked wrappers from 0.16.0 and earlier and updates them to the new guard with an ownership marker.
- Stamp each setup-owned whole file and the marked `config/session.ts` block with a leading `account-kit:owned sha256=<digest>` comment covering its path and body, so setup recognises unedited files from earlier versions and updates them cleanly instead of reporting conflicts when templates change. Unmarked files from earlier versions fall back to matching the unmarked generator output and receive the marker on the next update.
- Include private signup's `{ message }` body and `ManagedCommittedSuccess` (`{ committed: true }`) for every non-GET write and `auth.oauth.callback` in `ManagedSuccessBodies`, and include field rule-violation (`{ field, rule, message }`), JSON:API `source.pointer`, and `committed?: true` shapes in `ManagedErrorBody`.
- Export `TokenId` for access-token row identifiers (`ManagedTokenCredential.identifier`, `CurrentAccountInput.tokenId`, and `keepCurrent.tokenId`) instead of reusing `UserId`.
- Apply the configured `sessionManagement.idleExpiry` to existing browser sign-ins immediately. Access checks, `authentication.sessions.list`, `accountData.export`, `maintenance.prune`, `maintenance.pruneWithStatus` and `account-kit:prune` now use the earlier of the stored `expires_at` and `last_seen_at + idleExpiry`, then clamp by `absoluteExpiry`.
- `account-kit:setup` reports `#database/schema` resolution and `BaseModel` origin or inheritance diagnostics under `user.model` instead of `user.connection`. Explicit model connection overrides and legacy `user.connection` fields still report `user.connection`.
- `account-kit:doctor` now fails (exits 1) when `users.password` is `NOT NULL` and email-first signup (`registration` and `emailVerification` in `'set-password'` mode with registration not `'closed'`) is enabled, not only when social registration is enabled.
- `account-kit:doctor` now checks that the MySQL session `time_zone` resolves to UTC, probes `encryption.blindIndex` when managed session magic-link routes are registered (and `resolveMagicLinkVerifier` reports driver failures as `E_ACCOUNT_KIT_INVALID_CONFIGURATION` for `encryption`), and fails in production when `@adonisjs/limiter` uses the per-process memory store. `account-kit:setup --production` reports an action for a memory limiter store.
- `account-kit:setup` reports an origin variable with the same reason the application gives when it rejects that origin at boot.
- A rejected configured origin now names the reason (not an absolute URL, not HTTP(S), credentials, a query, a fragment or a missing host name) without repeating the configured value. Boot, `account-kit:doctor`, notification readiness and `account-kit:setup` share these messages.
- `account-kit:setup` reports an action when `'confirm-only'` email verification is chosen with reachable registration and without `passwordReset`, the recovery the security guide relies on in that mode.
- Declare the represented account in social OpenAPI bodies: `SocialFlowResult` and `auth.oauth.token` use `IssuedAccount`. OpenAPI generation for a social-only mount with `representAccount` now requires `openapi.accountSchema`.
- Refuse to boot when `createActionUrls` lacks a destination that an enabled capability needs, naming the field (for example `urls.magicLink`). Such configurations previously loaded and failed each email after its change was committed.
- Refuse to boot when `authentication.canAccess` is present but `undefined`, for example when a generated config reads `accountKitPolicy.canAccess` from a policy without that member. Omit the key to allow every account.
- **Breaking:** `authentication.changeRestriction` throws `E_ACCOUNT_KIT_USER_NOT_FOUND` (404) for an unknown `userId` instead of `E_INVALID_CREDENTIALS` (401), as `sessions.revokeAllForUser` does.
- **Breaking:** `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` now uses its parent's `code` (`'E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED'`) instead of `'E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED'`. The constructor export, HTTP status `422` and `field: 'email'` are unchanged.
- **Breaking:** `E_ACCOUNT_KIT_CAPABILITY_DISABLED` now extends `@adonisjs/core/exceptions`'s `RuntimeException` instead of `E_ACCOUNT_KIT`, with its own `(message?, options?)` constructor, `identifier` and `handle`. `accountErrorResponse`, managed routes and operator commands still map and diagnose it; callers that caught it with `instanceof E_ACCOUNT_KIT` should catch `E_ACCOUNT_KIT_CAPABILITY_DISABLED` (or `RuntimeException`) instead.
- The users adapter contract (`testing/adapter_contract`) is stricter: when an adapter has `listVisibleIds`, it pages through every user with `after` and fails on a repeated id, an oversized page or a missing seeded user; when it has `resolveMetadata`, it reads the user row from the named table under the package lock.
- `trx.after('commit', ...)` hooks registered inside a package transaction (`TransactionManager.run` or an Account Kit transaction) now run after commit is confirmed, the connection is released and the nesting scope has cleared, so they may call Account Kit operations. Failing commit hooks now throw `E_ACCOUNT_KIT_POST_COMMIT` instead of being silently dropped by Lucid.

### Deprecated

- `generateManagedOpenApi`'s `emailVerificationCompletionMode` option. Pass `config` instead; the option is removed in the next major release.

### Fixed

- Pre-filter expired sign-ins in SQL in `authentication.sessions.list` (`expires_at IS NULL OR expires_at > now`), binding a `Date` for the access-token table (matching `@adonisjs/auth`) and the driver timestamp string for `account_sessions`.
- Delete pending social identities on password reset whenever the `social_identities` table exists, so a provider sign-in kept while social sign-in was disabled no longer blocks that provider later.
- Cancel a pending email change and delete its proof in `authentication.changeRestriction`, so a change requested before access was restricted can no longer complete. Restoring access cancels a pending change too.
- Delete the replaced sign-in row when a repeat sign-in in the same session is rejected after issuance, so it no longer stays in the sign-in list.
- Treat the `sqlite3` client as SQLite everywhere: credential revisions keep milliseconds and `account-kit:doctor` requires `account_transaction_lock`. New installations get a users migration that checks the SQLite version on either client; existing migrations are unchanged.
- Advance the stored credential revision on a `credentials_changed_at` column without fractional seconds, so a sign-in issued between two changes in the same second is no longer kept.
- Keep the original login outcome and the `minRequestMs` floor when the limiter store fails during login bookkeeping. The failure is logged on `NODE_DEBUG=account-kit:login-throttle`.
- Log why breached-password screening gave no answer on `NODE_DEBUG=account-kit:breached-password`, in both failure modes.
- Throw `E_ACCOUNT_KIT_INVALID_CONFIGURATION` when an access-token id is not a positive safe integer, instead of listing or revoking sign-ins with `NaN` or rounded ids.
- Record the target choices in `config/account_kit_setup.pending.json` while setup applies. After an interrupted apply, other choices and `--check` report a blocking diagnostic naming the command that finishes it, and interactive setup offers the recorded choices.
- Check the migration directory again under the apply lock, so setup refuses to write a migration that a same-name file added after planning already provides.
- Leave the default `set-password` email verification completion mode out of saved setup choices, so Account Kit 0.16.0 can still read them. Unsupported-field and version errors in saved or pending choices say the file may come from a newer Account Kit.
- `account-kit:setup` reports a social credential variable whose environment-file assignment is duplicated or malformed as a blocking error, and one that refers to other values as an action to verify at runtime, instead of asking for the variable to be set.
- `account-kit:setup` treats a blank Mail mailer selector as unset, an action to confirm, instead of reporting unsafe Mail module origins.
- `account-kit:setup` names the session store an unset selector falls back to, such as `env.get('SESSION_DRIVER', 'cookie')`, instead of reporting an unresolved selection.
- The `account-kit:setup` Shield CSRF diagnostic no longer names `ACCOUNT_KIT_AUTH_STRATEGY`, a variable only the examples define.
- `account-kit:setup` reports when `defineCommands` excludes `account-kit:retirement-impact`, the command it needs to check login retirement, instead of a generic start failure.
- `node ace configure` keeps an `adonisrc.ts` that registers the commands through `defineCommands`, including an import alias, instead of adding the plain commands loader beside it and undoing its exclusions.
- `account-kit:setup` reports that its read-only account inventory could not complete and points at Account Kit configuration and database access, instead of always blaming the database.
- When `account-kit:setup` cannot start its read-only account inventory, it says the application may have failed to boot and suggests running any booting ace command to see the cause.
- `account-kit:openapi` reads `emailVerification.completionMode` through the same checked config resolution as `account-kit:doctor` and `account-kit:prune`.
- Check the configured guard name and strategy in `AccountKitSessionGuard.authenticateAsClient` (`loginAs`) and in `authentication.revokeCredential` when it is passed `current`, before any sign-in row is written or removed. A bare `{ terminate }` guard is still accepted.
- Keep revoked and expired browser sign-ins out after `sessionManagement` is turned off. A session that carries a sign-in handle is still checked against its sign-in record, and signing out still deletes that record; sessions without one are unaffected.
- Check every package table before pruning. `account-kit:prune` reports a missing table as `Table missing` and `maintenance.prune` counts it as zero; both prune the other tables instead of failing partway through the run.
- Return `verification_required` when a social sign-in retry for an unactivated account hits the activation resend limit, instead of a committed follow-up failure.
- Pass an `AggregateError` from activation after social signup on unchanged instead of wrapping it as `E_ACCOUNT_KIT_POST_COMMIT`. When activation's transaction work and its rollback both fail after the signup committed, the managed route answers 500 instead of 202 `{ committed: true }`; signing in again resends the activation.
- Accept a social link callback whose current account ID is a numeric string for an integer user ID.
- The invitation-scope migration template restores the email unique index before dropping the (email, scope) index on rollback, so a refused rollback on MySQL keeps invitations unique per scope. Its comment explains how to recover a migration generated earlier.
- Roll back and throw `RuntimeException` when a callback inside an Account Kit transaction (an `admit` or `canAccess` callback, or `TransactionManager.run` work) throws `E_ACCOUNT_KIT_POST_COMMIT` or `E_ACCOUNT_KIT_DELIVERY` before commit. Managed routes used to answer 202 `{ committed: true }` for the rolled-back change. The original error is the `cause`; password registration keeps `E_ACCOUNT_KIT_REGISTRATION_ADMISSION_FAILED`.
- Name the failure in the `account-kit:transaction` debug line when an after-commit callback on an application-owned Lucid transaction fails: the error's `code` or class name, never its message or stack.
- Describe passwordless managed signup in the generated OpenAPI document: the password policy applies only to a supplied password, and `authenticated: false` covers a signup without one.
- Document that the Lucid adapter stores `email_verified_at` on SQLite as process-zone wall time, the zone Lucid reads it back in, while the other adapters store ISO 8601 UTC; a SQLite-only test pins both encodings.
- Reject a Lucid `mapRegistrationData` that writes the `role` or `credentials_changed_at` column (or any other package-owned users column) through an attribute with another name.
- Keep the managed last-used-method hint when a managed route logs the browser out, so the signed-out visitor still sees how they last signed in. Only an allowlisted value is carried over, and a session that cannot be read or written does not fail the logout.
- Log a failed last-used-method hint write as a `hint_write_failed` recovery diagnostic. The session and extension writers now run independently, so one failing does not skip the other.
- Add a `failure` category to the `authentication_failed` diagnostic when signup's automatic sign-in fails: the error's `code`, or its class name when it has none. The message is never logged, and the 201 response is unchanged.
- Add the failed follow-up's `failure` category to the `delivery_failed` and `followup_failed` diagnostics of managed writes that answer 202 `{ committed: true }`, such as a tracked logout whose session end fails after its sign-in row is deleted.
- Log a provider failure behind the managed social callback's generic 400 `E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID` as a `provider_failed` warning with its `failure` category. The response stays generic.
- End the caller's browser session after a managed social unlink commits, as account deletion and revoke-all do. A denial before the commit keeps the session.
- Snapshot the managed route descriptors and options when `ManagedRoutes.register` runs. Changing a returned route or the options object afterwards no longer changes proof headers, throttling, access checks or extensions. Extension records that are class instances are kept as they are.

### Documentation

- Updated the proof transport, OpenAPI and notification capture stories against the merged handlers and verified their links and changed diagrams.
- Reconciled the Account Kit catalogue to source at `8b0bf003`, covering current tracked-session expiry, setup-owned file compatibility, and token-ID ownership; corrected setup environment-resolution guidance and verified affected references, flows and the documentation build.

## 0.16.0 - 2026-12-02

### Added

- Add `authentication.currentInTransaction(input, trx)` so callers can verify a live credential and keep its lock through their own database work.

### Changed

- Clarify the active-account check in the authentication guides and examples. The reports-route test covers unclaimed, active-unconfirmed, confirmed and pending address states.

### Fixed

- Scope access-token checks, exports and revocation to the configured native provider type and account ID. Set `authentication.tokenType` when the provider uses a type other than `auth_token`.
- Keep pending social identities through pruning so the original provider sign-in can request fresh activation after an unclaimed account’s proof expires.

## 0.15.0 - 2026-12-02

### Changed

- **Breaking:** Password signup in application mode requires a trusted admission callback as the second argument to `registration.register`. Managed routes continue to take the callback through `extensions.registration.admit`.
- Expose the kept sign-in’s credential revision on inactive address correction results and committed errors. Report actual corrections through `registration.email_corrected` and active address change requests through `email_change.requested`.
- Exclude expired sent invitations and obsolete pending proof records from account exports.
- Guide setup through matching guard settings and social prerequisites, diagnose unsupported historical fields, and check selected social credentials in deployment environment files. Custom mail templates omit unused sender and mailer references.
- Social authentication service results expose a `kind` discriminator. Managed HTTP status fields remain compatible and successful managed social sign-ins apply the account representation extension.
- Route native Account Kit session sign-in and sign-out through the Account Kit credential operations. Retry transient native authentication failures on the same request.
- Give managed magic-link bindings a consistent verifier across overlapping browser requests. Each stored proof controls its own expiry. Browser sessions with a bare legacy verifier require a fresh link.
- **Breaking:** A committed account export with a follow-up failure throws `E_ACCOUNT_KIT_POST_COMMIT` with the completed document in its `account_export` outcome. The managed route still sends the download.
- Include typed recovery data in committed password-change and session-revocation failures. Both committed error types expose `committed: true` in HTTP error responses.

### Fixed

- Distinguish commit, rollback and dirty cleanup in Account Kit transactions. Enforce the writer lock for both Lucid SQLite dialects and compare MySQL scalar identities consistently when consuming single-use rows.
- Retry transient callback, configuration and Lucid model-load failures. Keep a validated, frozen snapshot of social sign-in configuration and inspect Lucid model metadata once per successful load.
- Include active magic-link accounts in login-method retirement inventory and continue past accounts deleted during enumeration. Reject inactive account access before refreshing session activity and serialize tracked credential revocation under the account lock.

- Clear outstanding sign-in links, pending social proofs and callbacks, and browser session rows when signing out a target account everywhere.
- Allow a stale browser session to complete managed logout, and apply proof URL privacy headers to HEAD requests.
- Refuse expired invitation resends and revocations, recheck recipient eligibility when issuing invitations, and check eligibility before charging resend limits.
- Let users immediately request a new activation link after signup delivery fails.
- Reject conflicting setup flags, check live login methods when saved choices are missing or
  invalid, validate selected environment values consistently, report setup publication and cleanup
  failures accurately, and preserve existing command registration with dynamic providers.
- Let active accounts with no pending address or verification timestamp confirm their stored address through activation or password reset. Keep outstanding activation proofs on unclaimed accounts when they change passwords.
- Use the verification lifetime for inactive address corrections and apply the matching proof cooldown on retries. New verification token tables reject unsupported proof purposes.
- Refuse activation resend while an unconfirmed account has a pending address change, preserving its email-change proof.
- Enforce social callback intent and proof state, bind activation to the account's current address, and remove pending callback state when provider URL generation fails.
- Preserve confirmed relationships during activation and pruning, remove abandoned pending identities, and clear outstanding social handoffs during credential invalidation.
- Restrict password proofs to usable social actions and enforce the account access policy before committing verified social signup or issuing a handoff.
- Report setup source errors by file and require all managed outputs for generated readiness. Preserve application-owned files while retiring and restoring setup-owned authentication and Ally files.
- Reject ambiguous retirement flags, report operator failures with stable codes, and identify OpenAPI generation failures without printing a partial document.
- Separate managed OAuth callbacks from registration continuations and discard consumed browser state after follow-up failures.
- Clear stale session handles, protect the resolved session configuration from mutation, and reject route collisions before the router marks its routes committed.
- Report committed password and inactive address changes when session refresh fails, and remember successful password signup in the visitor’s sign-in method hint.

- Preserve unfaked session methods and let applications fake social methods when social sign-in is disabled.
- Report completed prune batches accurately, and apply the configured absolute session expiry to account exports. Delete retained access tokens when closing an account after a switch to sessions.
- Report incompatible notification transport and delivery settings as invalid. Claim credential notices before dispatch in the reference outbox, and rebuild git installs when sources or templates change.

## 0.14.0 - 2026-12-01

### Changed

- **Breaking:** Managed bearer tokens now default to a one-hour lifetime and no abilities. Set `tokenAbilities: ['*']` to explicitly grant all abilities, or `tokenExpiresIn: 'provider'` to delegate expiry to the host provider. Existing tokens retain their issued abilities and expiry.

### Added

- Managed signup can opt into `extensions.registration.hideAccountExistence`. Eligible requests receive a generic 202 response without sign-in, while new accounts still receive activation delivery.

### Fixed

- Verify retained invitations with a live expiry in the account-deletion test.

## 0.13.0 - 2026-11-30

### Added

- Support an explicit admission callback for managed password signup in application mode. New setup plans leave that route out in application mode. Direct application-owned registration continues to use `kit.registration.register`.

### Changed

- Share the native session guard's authentication decision across concurrent callers. Publish the user and emit the success event only after the Account Kit checks pass.
- Count Unicode code points when checking new-password lengths. Existing passwords continue to work for sign-in.
- Enable common-password and account email screening in new setup plans. Expand the offline list with 3,000 additional entries of 15 to 128 Unicode code points. Both checks are opt-in with direct `defineConfig`.

## 0.12.0 - 2026-11-30

### Added

- Add optional `sessionManagement.absoluteExpiry` for tracked browser sessions. The limit applies to existing and new sessions during authentication, device listing and pruning. Omit it to keep sliding idle expiry alone.
- Add `authentication.sessions.revokeAllForUser({ userId, trx? })` for application-authorised revocation of another account’s sessions or access tokens.
- Add opt-in local screening for common passwords and account or application terms, plus optional Have I Been Pwned screening for new passwords.
- Add `fakeAccountKit` from `/testing` to temporarily replace selected service methods in application tests and restore them on scope exit. The fake applies to the default service import and to managed routes that resolve the service from the container.

## 0.11.0 - 2026-11-29

- **Breaking:** Move admission to [`@kevinjohn/adonisjs-account-admission`](https://github.com/Kevinjohn/oss-adonisjs-account-admission). Update admission imports and provider registration, and use the companion package's `admission:*` commands. Keep existing `account_admissions` data and migrations.
- Expose `kit.users.findById`, `kit.users.findByEmail` and `kit.users.lock` for companion packages to use the configured adapter and user table. On SQLite, locking requires the transaction from `TransactionManager.run` or an Account Kit hook.
- Expose `kit.authentication.assertGuard` for guard compatibility checks and `readIsoTimestamp` from `/transaction` for UTC timestamp serialization.
- Add `onIssuedTransaction` to `kit.operator.invite` to write related records in the same transaction as an unscoped invitation replacement. The hook refuses a non-null scope.
- Report missing user adapter lookup methods as `E_ACCOUNT_KIT_INVALID_CONFIGURATION`. On SQLite, `TransactionManager.lockRow` now requires an Account Kit transaction, like `kit.users.lock`.

## 0.10.0 - 2026-11-28

AdonisJS code convention alignment.

- **Breaking:** Rename the admission container alias `account_admission` to `account_kit.admission`, and make admission `defineConfig` return an AdonisJS config provider that the admission provider resolves; a `config/admission.ts` that does not export `defineConfig(...)` is refused with `E_ACCOUNT_KIT_INVALID_CONFIGURATION`. Upgrade: replace `app.container.make('account_admission')` with `app.container.make('account_kit.admission')` or `app.container.make(AccountAdmission)`.
- Add the `./services/managed_routes` and `./services/admission` exports, each the container instance of its binding; the built exports spec loads both.
- **Breaking:** Remove the `'account_kit.callbacks'` and `'account_admission.callbacks'` container string aliases; resolve `AccountKitCallbackConfiguration` and `AdmissionCallbackConfiguration` by class.
- **Breaking:** Give `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` its own `code` (`'E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED'`) instead of reusing `'E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED'`.
- The configuration error for setting both credential hooks names `onCredentialsChanged` and `onCredentialsChangedTransaction`.
- The README middleware example shows the delegating access middleware that setup generates; a spec pins it to the generated source.
- Store demo overlay templates as `.ts.stub` files and strip the `.stub` suffix when `bin/demos/create_app.ts` copies them into a disposable demo app, removing the overlay lint/TypeScript ignore exemptions and retiring the `IMP-5` convention departure.
- **Breaking:** Replace `registerManagedRoutes(router, options)` and `managedRouteRegistration(router)` with the `account_kit.managed_routes` service the provider binds (typed as `ManagedRoutes`, exported as a type only so the binding is the one instance). Upgrade: in `start/account_kit_routes.ts`, write `const managedRoutes = await app.container.make('account_kit.managed_routes')` and call `managedRoutes.register(router, options)`; read a registration with `managedRoutes.registration(router)`. Setup generates the new form and treats either as an existing direct mount.
- `protectManagedSessionConfig` resolves to a new config object with the checked store factory instead of changing the application's resolved session config.
- `E_ACCOUNT_KIT_DELIVERY` and `E_ACCOUNT_KIT_POST_COMMIT` declare an optional, read-only `passwordChangeRevision`; read it with `passwordChangeRevision(error)` as before.
- Report single-use rows that change while they are consumed as `E_ACCOUNT_KIT_CONSUMED_ROWS_CHANGED` (500) instead of a core `RuntimeException`.
- **Breaking:** Remove the `./admission/commands` export. The admission approve, revoke, grant-invitation and bootstrap commands are now in `./commands`, are always listed and can be left out with `defineCommands({ exclude })`. Until the admission provider is registered, each writes one error line and exits 1. `account-kit:admission:install` registers only the provider. Upgrade: delete `() => import('@kevinjohn/adonisjs-account-kit/admission/commands')` from the `commands` array in `adonisrc.ts`; while it is there, `node ace` stops with `Package subpath './admission/commands' is not defined by "exports"` and exits 1.
- The OpenAPI summary of `account.credential.revoke` reads "Revoke the current session or access token".
- Package `build` with `!build/bin`, `!build/tests` and `!build/.prepare-complete` excluded, so new build output ships without a manifest change.
- Rename the managed guard callback `logoutCredential` to `credentialForRevocation`; the old key is no longer accepted. Name registration availability and account settings helpers for their behavior.
- Export optional auth types through `/types/auth`, document transaction cleanup errors and exercise admission provider boot in focused tests.

- Name migration placeholder helpers `migrationTemplateData` and place migration templates under `stubs/make/migration/`.
- Run the pre-install change classifier with native Node 24 TypeScript support.
- Move the auth, HTTP and transaction subpath entries under `src/` and keep their public export keys.

- Align reference application controllers, configuration, migrations and input recovery with AdonisJS conventions; check bounded display-field recovery with focused tests.

## 0.9.1 - 2026-11-26

### Changed

- **Breaking:** Rename `AccountKitCallbackRegistry` and `AdmissionCallbackRegistry` to
  `AccountKitCallbackConfiguration` and `AdmissionCallbackConfiguration`. Their container binding
  names and `register` methods are unchanged. Rename `LifecycleEvent` / `onLifecycleEvent` to
  `LifecycleNotification` / `onLifecycleNotification`, and `AdmissionEvent` / `onAdmissionEvent`
  to `AdmissionNotification` / `onAdmissionNotification`. Import `PasswordRules` instead of
  `PasswordPolicy`; the `passwordPolicy` configuration key is unchanged.
- **Breaking:** Replace `kit.authentication.logout(...)` with
  `kit.authentication.revokeCredential(...)` for session or access-token termination. The managed
  route name is now `account.credential.revoke`; its HTTP method and URL are unchanged.
- Public type declarations have one definition in type-only modules and are available from
  `/types` as well as their existing feature entry points. Stateful factories return class
  instances while preserving their arguments, structural return types and extracted callbacks.
- **Breaking:** Invalid `authentication.canAccess` return values throw
  `E_ACCOUNT_KIT_INVALID_ACCESS_DECISION`, a `RuntimeException` subclass, instead of
  `E_ACCOUNT_KIT_ADAPTER_CONTRACT`. The public response stays masked and token-guard faults retain
  `E_ACCOUNT_KIT_ADAPTER_CONTRACT`. Invalid expiry messages name `account_kit` and
  the affected key while preserving their cause.
- The generated users migration quotes table and column identifiers through bindings and owns
  its `tableName`. Transaction cleanup retains a thrown `undefined` as the first aggregate cause.
- Configure installs proof-header middleware before body parsing and Shield; existing explicit
  middleware selections remain supported. Compilation generates the root Ace command index and
  keeps the four admission commands separate.
- Type-contract tests run inside Japa with `@japa/expect-type`; shared models live in test helpers.

- The release workflow waits for the existing checks on the exact release commit and tests the
  newly packed archive before publication.

## 0.9.0 - 2026-11-26

### Changed

- **Breaking:** `defineConfig` now returns an AdonisJS configuration provider. Keep exporting its result from
  `config/account_kit.ts`. If application code reads the resolved configuration directly, use
  `await configProvider.resolve<ResolvedConfig>(app, config)` after boot. Import `configProvider`
  from `@adonisjs/core` and `ResolvedConfig` from `@kevinjohn/adonisjs-account-kit/types`.
  Replace direct `account_kit` container lookups with `account_kit.manager`, or resolve `AccountKit`
  by class. The class and service import resolve the same singleton.
- **Breaking:** Import `defineConfig` from `@kevinjohn/adonisjs-account-kit/admission` in `config/admission.ts`
  in place of `defineAdmission`.
- **Breaking:** Replace the managed access, proof-header and admission middleware factories with default class
  imports from `/middleware/managed_account`, `/middleware/proof_headers` and
  `/middleware/admission`. Instantiate each with the same options and call `instance.handle(ctx, next)`
  in the application's middleware. Update generated wrappers that still import the factories.
  Keep proof headers before body parsing and Shield.
- **Breaking:** Import `TransactionManager` from `/transaction` and construct it with the Lucid database.
  Replace `transaction(db, callback)` with `manager.run(callback)` and
  `lockRow(trx, table, id)` with `manager.lockRow(trx, table, id)`. Pass an explicit Luxon
  timestamp to `sqlTimestamp(client, at)`, for example `DateTime.utc()`.
- **Breaking:** Replace `await assertUsersAdapterContract(fixture)` with
  `await usersAdapterContract(fixture)()` from the same testing subpath. Capture helpers return
  a class instance. Invoke `last`, `tokenFor` and `clear` on that instance.
- **Breaking:** Supply `logger: () => logger` or an object with an `info` method to `createLogNotifications`.
  The application chooses the logger.
- **Breaking:** Rename the generated defaults `FRONTEND_URL`, `ACCOUNT_MAIL_FROM` and `ACCOUNT_SOCIAL_ORIGIN`
  to `ACCOUNT_KIT_FRONTEND_URL`, `ACCOUNT_KIT_MAIL_FROM` and `ACCOUNT_KIT_SOCIAL_ORIGIN` in
  environment files, schema entries and application references that use those defaults.
  Keep explicit setup choices aligned with the names your application uses.
- **Breaking:** Setup and admission install read selected values from the project's environment files.
  Pass explicit overrides with repeatable `--env=NAME=value`. For a shell-selected Lucid connection,
  pass the variable read by `config/database.ts`, for example `--env=DB_CONNECTION=postgres`.
  Pass `NODE_ENV` and `ENV_PATH` when selecting a profile or directory. Doctor uses the backend origin from
  `createActionUrls`; pass `--app-url=https://api.example.test` when that setting is absent.
- **Breaking:** Multiple post-commit follow-up failures are represented by an ordered array in the existing
  package exception's `cause`. Update diagnostics that read `cause.errors` to handle an array.
  A single follow-up failure still appears directly as `cause`.

### Documentation

- Refresh the 67 account user stories against current source, including public imports,
  configuration resolution, explicit setup environment selection and transaction failure outcomes.
  Check relative links, diagram rendering and formatting; preserve story IDs and paths.

## 0.8.0 - 2026-11-25

### Changed

- **Breaking:** When constructing `E_ACCOUNT_KIT_UNSUPPORTED_PROVIDERS_CONFIGURATION`,
  `E_ACCOUNT_KIT_UNSUPPORTED_CONFIG_SHAPE`, `E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG` or
  `E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE`, pass a single message string. Construct
  `E_ACCOUNT_KIT_INVALID_SETUP_SOURCE` and `E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE` with no
  arguments to use their built-in messages. Remove constructor options such as `cause`, `code`
  and `status` from calls to all six.

## 0.7.0 - 2026-11-24

- Document that callback factories run while `AccountKit` or `AccountAdmission` is being built, so application services that depend on them are resolved inside the callbacks; the README admission example now does this. Checked against the registry, provider and container code paths named in the issue, with the format and docs-build checks.

### Changed

- **Breaking:** Catch Account Kit exceptions with the `errors.E_*` constructors from the root
  export or import the constructors from `/errors`. The previous constructor names are removed.
  Instance codes, HTTP statuses and response mapping remain stable. `E_ACCOUNT_KIT_THROTTLED`
  accepts retry seconds and optional `{ cause }`. The constructor supplies the message.
  On committed operator failures, the JSON `fault.name` and Ace `failure` contain the
  new class name, such as `PostCommitException`.
- Add type-checked application examples for public functions, classes and methods in their TSDoc.

| Previous constructor                      | Replacement                                           |
| ----------------------------------------- | ----------------------------------------------------- |
| `AccountKitError`                         | `E_ACCOUNT_KIT`                                       |
| `InvalidConfigurationError`               | `E_ACCOUNT_KIT_INVALID_CONFIGURATION`                 |
| `AdapterContractError`                    | `E_ACCOUNT_KIT_ADAPTER_CONTRACT`                      |
| `InvalidInputError`                       | `E_ACCOUNT_KIT_INVALID_INPUT`                         |
| `InvalidTokenError`                       | `E_ACCOUNT_KIT_INVALID_TOKEN`                         |
| `ThrottledError`                          | `E_ACCOUNT_KIT_THROTTLED`                             |
| `AuthorizationError`                      | `E_ACCOUNT_KIT_AUTHORIZATION`                         |
| `InvitationManagementDeniedError`         | `E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED`          |
| `AccountAccessDeniedError`                | `E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED`                 |
| `InvitationNotFoundError`                 | `E_ACCOUNT_KIT_INVITATION_NOT_FOUND`                  |
| `SessionNotFoundError`                    | `E_ACCOUNT_KIT_SESSION_NOT_FOUND`                     |
| `IdentityNotConfirmedError`               | `E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED`                |
| `NoPasswordError`                         | `E_ACCOUNT_KIT_NO_PASSWORD`                           |
| `EmailAlreadyRegisteredError`             | `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED`              |
| `RegistrationEmailAlreadyRegisteredError` | `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` |
| `UserNotFoundError`                       | `E_ACCOUNT_KIT_USER_NOT_FOUND`                        |
| `InvitationPendingError`                  | `E_ACCOUNT_KIT_INVITATION_PENDING`                    |
| `DeliveryError`                           | `E_ACCOUNT_KIT_DELIVERY`                              |
| `PostCommitError`                         | `E_ACCOUNT_KIT_POST_COMMIT`                           |
| `CapabilityDisabledError`                 | `E_ACCOUNT_KIT_CAPABILITY_DISABLED`                   |
| `InvalidCredentialsError`                 | `E_INVALID_CREDENTIALS`                               |
| `InvalidSessionError`                     | `E_ACCOUNT_KIT_INVALID_SESSION`                       |
| `UnverifiedEmailError`                    | `E_ACCOUNT_KIT_UNVERIFIED_EMAIL`                      |
| `SocialTransactionError`                  | `E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID`            |
| `SocialIdentityAlreadyLinkedError`        | `E_ACCOUNT_KIT_SOCIAL_IDENTITY_ALREADY_LINKED`        |
| `SocialEmailMissingError`                 | `E_ACCOUNT_KIT_SOCIAL_EMAIL_MISSING`                  |
| `SocialUserNotFoundError`                 | `E_ACCOUNT_KIT_SOCIAL_USER_NOT_FOUND`                 |
| `SocialProofError`                        | `E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID`                  |
| `SocialLinkRefusedError`                  | `E_ACCOUNT_KIT_SOCIAL_LINK_REFUSED`                   |
| `LastLoginMethodError`                    | `E_ACCOUNT_KIT_SOCIAL_LAST_LOGIN_METHOD`              |
| `AdmissionRequiredError`                  | `E_ACCOUNT_KIT_ADMISSION_REQUIRED`                    |
| `AdmissionDecisionError`                  | `E_ACCOUNT_KIT_ADMISSION_DECISION`                    |
| `BootstrapApprovalChangedError`           | `E_ACCOUNT_KIT_BOOTSTRAP_APPROVAL_CHANGED`            |

The registration duplicate-email constructor preserves `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED`
as its instance code, HTTP 422 and the `email` field. The bootstrap approval-change constructor
preserves `E_ACCOUNT_KIT_INVALID_INPUT` and the operator's recovery diagnostic.

## 0.6.1 - 2026-11-24

- Report Ace operator failures once with safe guidance while preserving the original command error.
- Align the invitation OpenAPI fields with shared input bounds and managed role trimming.
- Align internal callable names with their behaviour and update the corresponding user story flows.
- Name the generated notification factory `createUnconfiguredNotifier` and keep the five
  cookbook patches aligned with the generated configuration. Use the patch from the same
  Account Kit release or checkout that generated the configuration.
- Preserve the existing `interactiveChoices` setup override, including dispatch from the
  noninteractive command path when a subclass supplies its own choices.

## 0.6.0 - 2026-11-23

### Added

- `defineCommands({ exclude })` from the new `@kevinjohn/adonisjs-account-kit/define_commands` subpath: a lazy command loader for `adonisrc.ts` that leaves the named commands out.
- `AccountKitCallbackRegistry` (container alias `account_kit.callbacks`) and, from `@kevinjohn/adonisjs-account-kit/admission`, `AdmissionCallbackRegistry` (`account_admission.callbacks`): an application provider registers the callbacks that call application code, so the config files hold plain options. `users` and `approval.authorize` become optional in the config types; `defineConfig` and `defineAdmission` check the registry-supplied fields when the service is first resolved, with the same errors as before. `account-kit:doctor` reads the merged config.
- `accountKitSessionGuard({ provider })` from the new `@kevinjohn/adonisjs-account-kit/auth` subpath: an `@adonisjs/auth` session guard that checks the Account Kit credential revision and sign-in handle, sets `auth.user`, offers `current()` and `forRequest()` for the authentication service, and supports `loginAs` through `authenticateAsClient`. `@adonisjs/auth` `^10.0.0` is a new optional peer dependency, needed only for this subpath.

## 0.5.2 - 2026-11-23

### Added

- Corrects the 0.5.0 notes, which omitted this addition: the `--migration-directory` flag on `node ace configure @kevinjohn/adonisjs-account-kit` and `account-kit:setup` (since 0.5.0) and on `account-kit:admission:install` (since 0.5.1) names the application-relative Lucid migration directory when setup cannot read it statically.
- Corrects the 0.5.0 notes, which omitted this addition: the exported `AdapterContractError`, code `E_ACCOUNT_KIT_ADAPTER_CONTRACT`, reports an invalid `authentication.canAccess` result or token guard value.

### Changed

- **Breaking since 0.5.0** (omitted from the 0.5.0 notes): `configure` exits with code 1 without writing when the Lucid migration path is dynamic and `--migration-directory` is not passed, when existing migration filenames are of mixed timestamp width, or when Account Kit migrations sit in `database/migrations` beside a different configured path. `account-kit:setup` reports the same cases as errors. Since 0.5.1, `account-kit:admission:install` refuses the same cases, and untimestamped host migration filenames are refused too.
- **Breaking since 0.5.0** (omitted from the 0.5.0 notes): an existing install whose Lucid migration path is dynamic must pass `--migration-directory` on every setup and configure run, including `account-kit:setup --check` in CI, and since 0.5.1 on every admission-install run.
- `AdapterContractError` now extends `AccountKitError`, so an invalid `canAccess` result or token guard value is answered with the generic `E_ACCOUNT_KIT_OPERATION_FAILED` 500 by the managed routes, `accountErrorResponse` and, on the application's own routes, `AccountKitError.handle`. Its class name and `E_ACCOUNT_KIT_ADAPTER_CONTRACT` code are unchanged.
- Managed routes log every masked 5xx error, other than an already-reported committed failure, through the request logger with the error and the route name, so the operator can find the cause the client does not see.

### Fixed

- Accept `--migration-directory` naming one of several configured Lucid migration paths, and pass guided setup checks when one configured path already holds every Account Kit migration. Configure and the admission installer now say that nothing was written when they stop on a migration-destination problem.
- Refuse `--migration-directory` when another configured Lucid path already holds an Account Kit migration (for the admission installer, its migration) that the named path lacks, or cannot be inspected, instead of planning a second copy that `migration:run` would fail on. The error names that path.
- Skip a configured Lucid migration path that setup cannot use, such as one outside the application, when choosing among several paths, so its position in `paths` no longer blocks selecting a valid path.
- Report a Lucid migration path outside the application, or a migration directory that is not a plain directory, as a guided setup diagnostic instead of an exception. Such diagnostics and migration ordering conflicts now name the migration directory (or `adonisrc.ts`) rather than `config/database.ts`, and the report's `migrationState` is `unknown` instead of `not-generated` when the directory could not be used.
- Reject an unsupported or repeated name in `account-kit:retirement-impact --providers` with a flag-specific message, exit code 1 and the `invalid_providers` failure, instead of reporting the inventory as unavailable.
- Describe password-reset follow-up failures accurately in the README and tutorial: a `DeliveryError` is an email failure, a `PostCommitError` a failed observer or listener. Explain in the glossary how recent proof is obtained, and list `magicLinkProvision` among proof-link notifications.

## 0.5.1 - 2026-11-22

- Preserve the identity and exact filesystem paths of existing nested migrations when rerunning guided setup or configure.
- Check the order of every planned migration, including against host migrations without numeric timestamps, and refuse unsafe plans before writing.
- Write the optional admission migration in the primary Lucid migration directory after existing prerequisites.
- Correct the generated API migration count and the sign-in, admission, pruning and verification stories.

## 0.5.0 - 2026-11-21

- Align setup, managed HTTP responses and compatibility contracts with the current implementation.
- Document and verify all 63 user stories and their user and implementation flows.

## 0.4.2 - 2026-11-20

- Let applications read the live credential revision inside an authenticated `withCurrent` transaction.
- Export `isCommittedFailure` for application-owned routes that recover from a failed follow-up.
- Include the scope of sent invitations in account exports, using `null` for unscoped invitations.
- Explain the separate service configuration and guided setup paths before configuration starts.
- Check the configured backend origin in Doctor and explain how to recover a missing application users table.
- Distinguish incomplete prune dry-run counts from tables with no expired rows.
- Verify the exact release archive in a fresh SQLite consumer and check the published checksum.
- Run the coverage-enabled SQLite suite once in the full local check.

## 0.4.1 - 2026-11-19

### Fixed

- Fix SQLite account transactions timing out in single-connection pools with Lucid 22.5.
- Return `link_required` when either social signup path encounters a duplicate email during account creation.
- Allow managed routes to start alongside application routes whose simple sticky lookaheads
  exclude the managed paths.

## 0.4.0 - 2026-11-16

- Preserve managed session magic-link verifiers across successive requests for different or unknown addresses.

### Changed

- The social sign-in setup prerequisite no longer exposes an internal planning identifier.
- The `node ace account-kit:invite` command description now clarifies that it replaces a pending
  invitation only for the same address and scope.
- Configuration classes retain inherited users, social settings and optional hooks. Transactional
  hooks run with their original instance, including private fields.
- `UpdateProfileInput` and the account operations guide now clarify that profile-only updates also
  require current-password identity proof, or purpose-bound `recentProof` for social-only accounts.
- The registration guide now explains that registration without `emailVerification` leaves
  activation to a host-owned workflow; Account Kit's verification operations remain disabled.
- Stateful `authentication.canAccess` methods retain their original receiver during login and
  protected access, including methods that read private class fields.
- Account deletion removes recorded sessions before deleting the user even after authentication
  is disabled, including custom schemas without foreign-key cascades. Doctor checks require the
  session table when account deletion is enabled.
- Doctor checks the configured bearer-token table whenever access-token authentication is
  enabled and names the application's Auth migration when that table is missing.
- Password-reset and magic-link lifetimes start after the locked account read and eligibility
  checks, so time spent waiting for a database lock does not consume a newly issued proof.
- Access restriction changes invoke the configured post-commit credential observer after the
  restriction and credential revocation commit. Observer failures surface as committed failures.
- Concurrent acceptance of different invitation scopes for one address claims the unique
  user email before consuming invitation rows, matching verified social signup. The losing acceptance
  reports a used link instead of a database deadlock.
- Admission bootstrap now commits the replacement invitation and its matching approval together.
  A failed replacement preserves the previous link and approval.

- Login-retirement inventories now use visible user IDs from the maintained Lucid adapter, so
  retained soft-deleted accounts do not make the inventory unavailable. Custom adapters can
  provide `UsersAdapter.listVisibleIds` to apply their own visibility rules; other adapters keep
  using the configured physical users table, and unresolved listed IDs still fail closed.
- Setup skips per-account login-retirement inventory when the live authentication configuration
  shows that every currently enabled method will remain. Its zero inspected/affected counts mean
  no accounts were scanned; actual retirement requests still require a full inventory, and the
  standalone retirement-impact command continues to count every account.
- `node ace account-kit:setup --apply` that fails after writing some files now names the files
  already written and says a rerun continues from there. Before, it printed only the underlying
  error. The written-file list includes a file published before temporary-file cleanup fails, and
  lock cleanup failures no longer hide the apply error. A failure before any file is written
  reports the original error when cleanup succeeds.
- The `config/account_kit.ts` written by `node ace configure` builds account links with
  `createActionUrls` and the setup command's default paths (`account/recovery`,
  `account/verification`, `account/email-change`), so both commands write the same links and apply
  the same HTTPS and loopback origin rules. Links use `FRONTEND_URL` when set, else `APP_URL`;
  configure declares `FRONTEND_URL` as optional in `start/env.ts`. Existing config files are not
  rewritten. The recipe patches and the getting-started guide follow the new paths.
- The social handoff checks the verifier against the stored challenge with the same constant-time
  comparison as magic links, and the PKCE challenge and verifier rules live in one module. The
  managed `auth.oauth.token` route rejects a verifier longer than 128 characters with a field error,
  as the service already did; its OpenAPI schema states the bound.
- Saved setup choices no longer record `user.connection`, `user.primaryKey`, `user.emailColumn`,
  `user.passwordColumn` or `user.verifiedColumn`, which had one supported value each. Setup still
  reads a saved file that lists them, drops each one that holds its supported value, and reports any
  other value as before.
- Breaking: `AccountErrorResponse` now matches the managed routes' error responses. It adds
  `contentType` and a `Vary: Accept` header. Calls with an options object may negotiate JSON:API,
  whose entries carry `title` instead of `message`; code that reads either entry property must narrow
  the union first. Calls without an options object return plain JSON entries with `message`.
  `accountErrorResponse` accepts `accept` and `proof` options, and `ProofKind` is exported.
- Breaking: `registration.register` refuses closed registration (`registration.availability:
'closed'`) with `AuthorizationError`, as the managed signup route does. An application-owned
  signup route that maps it with `accountErrorResponse` now answers 403 `E_ACCOUNT_KIT_FORBIDDEN`
  instead of 500 `E_ACCOUNT_KIT_OPERATION_FAILED`. A disabled `registration` capability still
  throws `CapabilityDisabledError`.
- Breaking: `UsersAdapter.findByEmail` and `findById` no longer take an `options` argument, and the
  Lucid adapter ignores `{ forUpdate: true }`. The package locks user rows itself. Code that called
  the Lucid adapter directly with `{ forUpdate: true }` loses that lock and should run its own
  `trx...forUpdate()` query. A custom adapter that still declares the parameter keeps type-checking.
- Breaking: `new AccountKit(...)` no longer accepts the `encryption` input, which was ignored and
  deprecated since 0.3.0. Remove it from direct constructor calls; the provider never passed it.

### Fixed

- `accountErrorResponse(error)` now types its default JSON entry with `message` and its content type
  as `application/json`; calls with an options object retain the negotiated response type.
- Package preparation now skips compilation only after both compilation and template copying have
  completed, so a partial build is retried on the next install.
- Setup retirement inventory returns zero accounts without querying user data when no login
  methods are configured.
- Social identity conflict detection matches the exact provider/subject constraint, preserving
  unrelated failures with overlapping constraint or column names.
- Operator reset links build their URL before replacing an existing proof, so a URL-builder
  failure in print or send mode preserves the live reset link.

- Configure and the admission installer recognize an existing command lazy import regardless of
  whether its string uses single or double quotes, so repeated runs do not register duplicates.
- Inactive email corrections through `updateProfile` or `requestEmailChange` no longer require
  `credentials_changed_at` when authentication is not configured.
- Social signup reports activation lookup or issuance failures as committed follow-up failures,
  preserving the cause and existing delivery-error handling after the account has been created.
- Social callback and continuation signup follow-ups use only the committed transaction attempt,
  preventing activation or invitation events from escaping a rolled-back SQLite retry.

- `socialAuthentication.provePassword` (the managed `account.socialProof.password` route) spends
  the account's `identity:user` budget before checking the password, as password change, profile
  changes, export and deletion already do. Repeated attempts now end in `ThrottledError`.
- The exported `ManagedRequestBodies['account.invitation.send']` and
  `ManagedQueries['account.invitation.list']` types include the optional `scope` the routes already
  accept.
- `accountErrorResponse` runs the managed routes' mapper: it returns the per-kind invalid-token
  code when given `proof`, keeps `field: 'email'` for a duplicate registration email, and negotiates
  JSON:API and sends `Vary: Accept` as the managed routes do.
- Setup reports a migration template that is missing or cannot be read even when the plan already
  holds a `database.*` or `user.*` error. Before, the plan left the migrations out and said nothing
  about the read.

## 0.3.4 - 2026-11-09

### Changed

- The API example is defaults-only: integer user IDs and a `users` table, with no
  `ACCOUNT_KIT_USERS_TABLE` or `ACCOUNT_KIT_USER_ID_TYPE` switches in its model, controllers or
  migrations. `pnpm test:consumer` renders the other users table and ID type variants over a copy
  of the example; a test keeps the committed example equal to the default rendering and checks a
  rendered variant's foreign keys. The existing-data upgrade and rollback checks of the example
  schema spec now run for the default cell only.
- The `checks` workflow classifies the change first. A pull request or push that changes only the
  starter workflow's pinned ref, or only the root README, runs a focused job (that file's
  formatting and the specs that read it); everything else runs the full matrix on both databases.
  `pnpm check:changed` applies the same two cases locally and prints the classification and its
  reason. `checks-gate` reports the selected path's result.
- The `checks` workflow lints once, on the SQLite leg. Its test and compile steps run with pnpm's
  pre and post scripts off, so `pretest` and `precompile` no longer repeat lint in CI; the package
  scripts, coverage thresholds and built-package checks are unchanged.
- The starter integrations run at release and on manual dispatch only. `release.yml` calls the
  `starter-examples` workflow after the main-only guard, and packaging waits for all four kits;
  pull requests and pushes to `main` launch no starter job.

## 0.3.3 - 2026-11-08

### Added

- `admission.record(userId, trx?)` returns one user's admission record, including the invited role,
  inside the caller's transaction when given one. Applications no longer need to query
  `account_admissions` directly.

### Changed

- Docs: the sessions recipe's guard and the core API guide's public-write limiter are now the example
  apps' code, and a test keeps them in step. The sessions recipe names the file
  `app/services/session_guard.ts`, as the examples do.

### Fixed

- Examples: the API admission test uses a malformed ID for every user ID type, including string and UUID.

## 0.3.2 - 2026-11-07

### Fixed

- Examples: the Inertia Vue `.gitignore` describes `vendor` as a packed package build, like the other examples. Closes #796.
- Examples: the API and Hypermedia `database/schema.ts` match their migrations again (the invitation `scope` column and the `rate_limits` table), and the examples workflow fails when a fresh migration changes a committed schema. Closes #792.

## 0.3.1 - 2026-11-06

### Changed

- Development dependencies resolve to the dependency baseline shared with masquerade and soft-delete. No runtime or package behaviour changes.

## 0.3.0 - 2026-11-06

### Added

- Scope invitations: `scope` on `Invitation`, `invitations.send`, `invitations.list`, the managed send and list routes and `account-kit:invite --scope`; one pending invitation per address and scope; acceptance applies every pending invitation for the address in ascending scope order; `authorize.invite` and `authorize.listInvitations` receive `context.scope`. The `add_scope_to_account_invitations` migration adds the column and the per-scope unique index. Existing installations re-run `node ace configure @kevinjohn/adonisjs-account-kit` to add the migration, then `node ace migration:run`; `account-kit:doctor` reports the missing column.
- Export `transaction`, `lockRow`, `sqlTimestamp` and `readTimestamp` from `@kevinjohn/adonisjs-account-kit/transaction` for packages built on Account Kit.
- Compile the package on install when `build/` is missing, so a git commit pin installs a built package.
  pnpm 10 and later refuse to run that build until the app lists the package under `allowBuilds`
  in `pnpm-workspace.yaml`, using the exact entry pnpm prints for the pinned commit.

### Fixed

- Leave `ctx.auth.user`, `isAuthenticated` and `getUserOrFail()` set for the selected guard after `managedAccountMiddleware` and `admissionMiddleware`, without a second credential lookup.
- Preserve SIGINT and SIGTERM exit status in changed-file checks.
- Preserve deliberately cleared native profile fields through validation and password recovery, expose required email fields, and improve theme labels, status contrast and keyboard focus.
- Show terminal recordings as static previews until playback is requested, with keyboard-operable Show/Hide controls and a static README preview.
- Protect application-owned proof responses before routing and early rejection, with canonical correction and safe renewal feedback, query suppression and no-referrer handling in the standalone apps and reset cookbooks.
- Distinguish delivery and observer failures in committed-account feedback, and describe verification resend suppression without promising a new email during the one-minute cooldown.

- Always attempt shutdown of consumer PostgreSQL clients after connection or query failure, preserving operation and shutdown failures together.

- Install each generated demo from its exact uniquely owned package archive and retain archive-derived metadata and SHA-256 evidence beside the app.

- Restrict destructive demo recording to attested generated SQLite apps and bound cleanup of recorder-owned processes after failure or interruption.

- Publish setup-choice JSON downloads, correct guide anchors and generated API edit links, and clarify recipe imports and trusted-proxy prerequisites.
- Require literal boolean authentication policy results across password, magic-link and social sign-in, preserving provisional-credential cleanup and callback failures.
- Reject noncanonical numeric managed-route IDs and unsupported notification-readiness modes.
- Validate social callback paths without URL normalization changes, and bound inspected environment-variable names before resolving them.
- Apply the existing trusted-origin rules to the doctor's `APP_URL` check without claiming to exercise custom URL callbacks.
- Report static adapter configuration faults with `InvalidConfigurationError` and precise fields while preserving lazy resolution and operational failures.

- Fix permanent account deletion through the Lucid adapter for active user models composed with
  `SoftDeletes`, preserving model delete hooks, transaction rollback and invitation retention options.
- Pass an explicit recipe key from the full check profile to the recipe test.
- Reject selected changed-file test gates that execute no cases; skipped and todo-only summaries do not count as execution, while expected-failure regressions do.

### Changed

- Breaking: account deletion through the Lucid adapter now removes the user row of a model composed
  with `SoftDeletes` instead of soft-deleting it. Application tables whose foreign keys reference
  users must cascade or be cleared in `onAccountDeletingTransaction`, or the deletion rolls back.
- Breaking: `authentication.canAccess` must resolve to `true` or `false` on every sign-in and
  session check. Any other value, such as `1`, `0` or a row, now throws instead of allowing or
  denying access; the managed routes answer `E_ACCOUNT_KIT_OPERATION_FAILED`.
- Breaking: managed routes on an access-token guard with `authentication` enabled throw
  `InvalidArgumentsException` at registration unless the guard sets `logoutCredential`. Before,
  logout answered 204 and left the bearer token valid.
- Breaking: listing admissions requires an admitted actor. A revoked or undecided approver gets
  `AuthorizationError`, and `authorize.list` receives `(actor, {})`.
- Breaking: linking a social provider requires a confirmed email. `begin({ intent: 'link' })` and
  the link callback throw `UnverifiedEmailError` for an unconfirmed account.
- Breaking: `resendInvitation` throws `EmailAlreadyRegisteredError` (409) when the invited address
  has since signed up.
- Changed: a social sign-in whose provider address is unconfirmed, for an account that is not yet
  activated, resends the activation email and returns `{ status: 'new',
emailVerificationRequired: true }` instead of throwing `SocialUserNotFoundError`.
- Changed: `requestAdmission` from an account that already has a decision records the request but
  emits no `admission.requested` event.
- Changed: with `sessionManagement`, account export includes a `sessions` list of signed-in
  devices, and signing in again in the same browser deletes the sign-in it replaces. Session
  guards can expose the optional `previousHandle()` for this.
- Changed: `updateProfile` accepts `keepCurrent`. On the managed profile route, correcting the
  address of an unconfirmed account keeps the caller signed in.
- Changed: a managed logout from a session that is no longer valid ends it and answers 204
  instead of 401. Logout without a signed-in user still answers 401.
- Changed: password login reserves an attempt from each login budget before checking the
  password, so parallel guesses cannot exceed the budget. Correct logins and unrelated failures
  give the attempt back.
- Changed: setup keeps an edited `config/account_kit.ts` or migration when the saved choices are
  unchanged, and `--check` no longer reports it as a conflict.
- Changed: package 422 responses from managed routes follow the request's `Accept` header, so a
  JSON:API client receives `{ errors: [{ code, title, source: { pointer } }] }`, with
  `Cache-Control: no-store` and `Vary: Accept`.
- Changed: `node ace account-kit:setup` writes warnings and progress to stderr and only the report
  to stdout.
- Changed: account export reports `credentialsChangedAt` as `null` when the configuration has no
  `authentication`.
- Deprecated: the `encryption` input to `new AccountKit(...)` is ignored. Remove it from direct
  constructor calls; it is still accepted for source compatibility.

## 0.2.0 - 2026-11-03

- Changed: managed-route setup and argument errors throw `InvalidArgumentsException` instead of a bare `Error`, and route-collision errors do the same; messages are unchanged.
- Breaking: `accountErrorResponse` returns `{ errors: [{ code, message, committed? }] }`, the envelope the managed routes send; helper code `E_ACCOUNT_KIT_AUTHORIZATION` is now `E_ACCOUNT_KIT_FORBIDDEN`, every 5xx returns `E_ACCOUNT_KIT_OPERATION_FAILED`, and `InvalidSessionError` returns `E_INVALID_CREDENTIALS`. Package errors handle themselves through the AdonisJS exception handler, and error responses set `Cache-Control: no-store`.
- Changed: a post-commit failure on a managed route that has no committed-success path renders the 500 operation-failed response directly instead of being rethrown.
- Changed: `defineConfig` keeps prototype methods on `authorize`, `urls` and `notify` objects and binds them; the resolved configuration is frozen.
- Breaking: `InvalidCredentialsError.status` is 401 and `InvalidTokenError.status` is 400; the HTTP responses already used these.
- Breaking: A notice-only failure on password reset, password change, or email change now throws `DeliveryError` instead of `PostCommitError`; `afterCommit` has been removed from `src/effects.ts`.
- Breaking: Applications that guard `passwordChangeRevision(error)` with `error instanceof PostCommitError` must drop that check; the helper now also returns the committed revision for `DeliveryError`.

### Breaking

- Configuration errors are now `InvalidConfigurationError` instances with code
  `E_ACCOUNT_KIT_INVALID_CONFIGURATION` and a `field`; they remain `RuntimeException` instances.

## 0.1.5 - 2026-11-03

### Changed

- Package renamed to `@kevinjohn/adonisjs-account-kit`. Migration: reinstall from the new tarball and remove the old dependency with `pnpm remove adonisjs-account-kit`, so a missed import fails instead of loading the 0.1.4 copy; replace `adonisjs-account-kit` with `@kevinjohn/adonisjs-account-kit` in imports; change the provider line in `adonisrc.ts` to `@kevinjohn/adonisjs-account-kit/account_kit_provider`.

- Update setup diagnostics to describe ambiguous module origins.

## 0.1.4 - 2026-11-02

- Recognize configured provider registrations structurally and stop before generating files when
  the application configuration cannot be inspected safely. For dynamic provider lists, document
  manual registration and the explicit `--provider-registered` step to complete setup.
- Reload invitation-management actors under the account lock in each authorization transaction.
- Reference examples: keep native-form credential values out of validation flash data, allow
  signup without a name, and honor configured user tables and ID types across the API migrations.
- Docs: magic-link inspection states what it checks; it does not evaluate `canAccess` or guarantee
  sign-in.
- Docs: the README is now a short overview with install and a quick example; the production
  checklist moves to the operations guide.
- Add `homepage` and `bugs` to `package.json` for the npm package page.
- Contributors: `pnpm format:check` runs Prettier on every tracked file, before lint and tests in
  `pnpm test`, `pnpm check:changed` and the `checks` workflow.
- Contributors: `pnpm check:changed --static` runs every step except the full test suite, and its
  lint step uses the root ESLint config for changed example-app files.

## 0.1.3 - 2026-10-27

No runtime changes from 0.1.2.

- Add doc comments to every function, class, method and type the API reference publishes; the docs
  build now fails when one is missing.
- State that `assertGuard` checks the guard strategy as well as its name.
- Replace machine-local paths in the Hypermedia/Edge and Inertia Vue recipe evidence with placeholders.
- Contributors: Node 24 is pinned through `devEngines`, `pnpm check:changed` checks a branch's
  changed files, and `pnpm test` enforces coverage thresholds.

## 0.1.2 - 2026-10-25

- Re-check `authorize.invite` inside the invitation insert transaction with `context.trx`, after
  locking the actor row; a demotion that commits between the pre-check and the insert now rejects
  the send.
- Add `authentication.withCurrent(input, run)`: `current` plus an application callback in the same
  transaction under the account and sign-in row locks, with the caller's sign-in id.
- Add `onSessionsRevokedTransaction(user, context, trx)`, run inside
  `authentication.sessions.revoke` and `revokeOthers` with the deleted sign-in ids
  (`SessionsRevokedContext`).
- Make adding password reset to an existing AdonisJS 7 login the first adoption path, with a
  shared integration guide, ownership map and annotated API starter diff.
- Add pinned-starter reset recipes and runnable acceptance checks for API, Inertia React,
  Inertia Vue and Hypermedia/Edge, including failed proofs, recovery feedback and rejection of
  both pre-existing credentials after reset.
- Add an existing-application invitation recipe with application-owned owner authorization,
  one-time acceptance and local proof-capture evidence.
- Verify native Edge forms without JavaScript, explicit validation recovery with proof-page
  privacy headers, and an inferred React route-client type fixture with safe validation errors.
- Add regression coverage for credential-notice outbox recovery across a worker process restart,
  including the duplicate-delivery boundary and an interruption mutation check.
- Separate implemented behavior, automated checks, historical manual observations and limits in
  the example records; document reuse of the API-monorepo backend without adding another app.

## 0.1.1 - 2026-10-22

- Fix `node ace` commands and the managed HTTP entry failing to load on AdonisJS Core 7.0.0 to 7.5.0; `configProvider` now comes from the root `@adonisjs/core` export.
- The minimum-version consumer check now loads every entry point and runs `migration:run` on Core 7.0.0.

## 0.1.0 - 2026-10-22

Initial public alpha. Distributed as a GitHub release tarball; not yet published to npm.

- Add `socialAuthentication.acceptLink` so an application can refuse a provider account before it is linked, with `SocialLinkRefusedError` (403 `E_ACCOUNT_KIT_SOCIAL_LINK_REFUSED`).
- Add `authentication.inspectAccountAccess` and its generic `AccountAccessDeniedError` for reading an account's eligibility and credential revision without a credential for it.
- Document example distribution prerequisites and expose API proof links only in development for contributor smoke checks.
- Keep local databases, secrets and installed artifacts out of fresh packed-consumer checks.

- Leave the API and hypermedia examples unchanged after their documented setup, and clear an unused lint directive in the API example.
- Organize adoption instructions by application stack and new or existing application, with focused recipe entry points.
- Add a native Edge account example with public proof flows, verified access and revocable database sessions.
- Add focused existing-application recipes for reset, verified access, configured mail, custom fields and selective managed endpoint replacement.
- Add a runnable Inertia Vue account example with verified access, settings, recovery and accessible form feedback.

- Document a shared account-journey acceptance contract and distinguish example implementation from verification evidence.

- Add profile and pending-email settings with explicit email-change confirmation to the Inertia example.
- Recover the Inertia example signup flow when account creation commits but notification or initial sign-in fails.
- Improve account example contrast, keyboard focus, page landmarks, reduced motion, and narrow-screen layout.

### Added

- Account forms in the Inertia example announce validation errors, focus a field summary, and use
  readable field names; the reset recipe includes labeled inputs and matching error keys.
- The Inertia example accepts password-reset links during an existing session, signs out after a
  successful reset, ends the current browser session before redirecting from completed email
  verification, and describes invalid, used, or expired proof links accurately.
- Password reset with single-use, expiring, hashed proof tokens and a generic response for unknown
  addresses.
- Email verification and self-service registration with open, closed or application-controlled
  admission and trusted mapping of extra profile fields.
- Invitations with role, authorization callbacks, resend, revoke, cursor-paged listing and
  separate actor and recipient rate limits.
- An invitation is accepted when its address is first confirmed without the link: a new social
  account with a provider-verified address, account activation, or a password reset that confirms
  the account. `onInvitationAccepted` runs in that transaction and `invitation.accepted` is
  reported after commit.
- Password change, verified email change and profile updates behind the current password.
- A self-service password change can keep the caller's own sign-in (`keepCurrent`) and returns
  the new credential revision. The managed route keeps the calling session or token, and the
  managed session guard gains `refresh(revision)`. `passwordChangeRevision(error)` returns the
  committed revision from a `PostCommitError`, so the caller's session survives a failed follow-up.
- Users adapters can hash a new password before the write transaction opens (optional
  `hashPassword` and `setPasswordHash`; `create` receives `passwordHash`). The shipped adapters
  implement both, so a slow hash no longer holds the SQLite writer. Reset and activation completion
  now hash before the token is checked; throttle the routes that call them.
- Session and opaque-token login through an existing AdonisJS Auth guard, with failed-attempt
  limits and credential revocation on every credential change.
- Optional Google and GitHub social sign-in through Ally, with safe linking, recent proof and a
  one-time PKCE handoff.
- Optional magic-link sign-in (`magicLinkLogin`, `kit.magicLink`): a one-use, 15-minute email link
  bound to the requesting client by a PKCE-style verifier, for session and access-token guards,
  with managed routes under `auth/magic-link`, the `magicLinkProvision` email, the
  `E_ACCOUNT_KIT_INVALID_MAGIC_LINK` managed error code, setup support and pruning. Every credential change
  deletes outstanding links, so the `login_link_tokens` table is required in every
  installation.
- Optional sign-in management (`sessionManagement`, `kit.authentication.sessions`): list the
  account's sessions or access tokens and revoke one, all others, or all, with managed routes under
  `account/sessions`, `SessionNotFoundError`, setup support and pruning. Session sign-ins are
  recorded in the `account_sessions` table, which every credential change clears, so the table
  is required whenever `authentication` is configured.
- Optional account export and deletion (`dataExport`, `accountDeletion`, `kit.accountData`): a
  versioned JSON export merged with `exportAccountData`, and permanent deletion of every package row
  and the user row with `onAccountDeletingTransaction`, an `accountDeleted` email and the
  `account.deleted` lifecycle event. Both need fresh re-authentication (current password or an
  `account_export` / `account_delete` proof). Managed routes `POST account/export` and
  `DELETE account`, the optional `UsersAdapter.delete` (Lucid adapter and contract suite included),
  and setup support.
- Built-in account emails for AdonisJS Mail, trusted action-link builders and a notification
  readiness check.
- An optional managed JSON backend (`adonisjs-account-kit/http`) for apps that do not want to own
  the routes.
- A Lucid users adapter and a reusable adapter contract suite for custom adapters.
- Ace commands: `account-kit:setup`, `account-kit:prune`, `account-kit:retirement-impact` and
  `account-kit:doctor`, which checks config, limiter, `APP_URL` and database tables.
- `account-kit:doctor` also checks deletion cleanup tables and password nullability for enabled
  passwordless social registration, then names the callback and credential flows it did not test.
- `createLogNotifications` prints account emails and their links to the logger during development.
- `createMailNotifications` and `createLogNotifications` resolve the AdonisJS Mail and logger
  services when a message is sent; both `mail` and `logger` are optional.
- Built-in account emails can be translated into one site-wide language: pass an `@adonisjs/i18n`
  instance as `i18n` to `createMailNotifications` (resolved when each message is sent) or as the
  fourth argument of `renderAccountMessage`. Keys are `account_kit.emails.<kind>.<part>` and
  `account_kit.emails.copy_link`, each falling back to the English text. Output without `i18n` is
  unchanged.
- `adonisjs-account-kit/testing/notifications` captures notifications in application tests and
  returns the proof token from the latest link.
- `adonisjs-account-kit/ally` exports the Ally social provider adapter.
- The provider registers an `account_kit` container alias, typed through `ContainerBindings`, so
  `app.container.make('account_kit')` resolves the same `AccountKit` singleton.
- Doc comments on every public export, so the generated API reference describes each type,
  option and service method. Types the reference named but could not link are now exported as
  types only: `LucidModelRow`, `LucidUsersAdapter`, `LucidCreateAttributes`, `MessageLogger` and the
  `socialIntents`, `sensitivePurposes` and `socialProviderNames` lists behind the social union types
  from the package root, and `ExistingRoute`, `RoutePatternToken`, `ManagedSessionGuardOptions`,
  `ManagedTokenGuardOptions`, `ManagedSessionConfiguration`, `ManagedSessionStoreFactory` and
  `ManagedSocialExtension` from `adonisjs-account-kit/http`. No runtime export is added.
- Operator commands `account-kit:invite` and `account-kit:reset-link` (and the `kit.operator`
  services behind them) for shell-trusted invitations and reset links, with `--print` for
  printed links and JSON output.
- `account-kit:openapi` and `generateManagedOpenApi` produce an OpenAPI 3.1 document for the
  mounted managed routes; the `openapi` option of `registerManagedRoutes` carries schemas for
  replaced validators and account representations.
- `adonisjs-account-kit/adapters/drizzle`, `/adapters/prisma` and `/adapters/sql` adapt users
  tables defined with Drizzle, Prisma or plain SQL. They read the table definition and run every
  query through the package's Lucid transaction.
- The adapter contract checks that create, password, and registration-data writes roll back with
  the transaction, and that a password-less user never verifies.
- Tested on SQLite and PostgreSQL 16. MySQL 8.4 is experimental and uses the `mysql2` client with
  `timezone: 'Z'` and a UTC session time zone; see [compatibility](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/main/docs/reference/compatibility.md).
- Generated timestamp columns have millisecond precision, so MySQL does not round expiries and
  credential revisions to the second. Existing installations keep their columns.
- Managed route errors are translated through `@adonisjs/i18n` when the application uses it,
  as the official AdonisJS packages do: the message for code `X` is looked up as `errors.X` in
  the request's locale, with the English message as the fallback. `extensions.message` now
  receives the translated message as its default. The duplicate-email and password-policy 422
  messages are looked up as `validator.shared.messages.unique` and
  `validator.shared.messages.passwordPolicy`, the keys the VineJS messages provider reads.
  The password-reset and magic-link acknowledgements are looked up as
  `account_kit.password_reset_requested` and `account_kit.magic_link_requested`.
  `accountErrorResponse(error, { i18n })` looks up its message as `errors.<code>` the same way;
  the translator type is exported as `AccountKitTranslator`.
- Optional admission module (`adonisjs-account-kit/admission`, #518): after authentication and
  email verification, require an allowed email domain, invitation evidence and approval, each
  optional and cumulative. Adds `defineAdmission`, the `AccountAdmission` service and provider,
  `admissionMiddleware`, `withInvitationEvidence`, `withAdmissionCleanup`, the
  `account_admissions` migration stub, `AdmissionRequiredError` and `AdmissionDecisionError`.
  "Admission" now names this module; who may create an account is _registration availability_.
- Admission decisions (#518): `request`, `approve`, `reject`, `revoke` and cursor-paged `list` on
  `AccountAdmission`, `onAdmissionEvent`, and the commands `account-kit:admission:install`,
  `account-kit:admission:approve`, `account-kit:admission:revoke` and
  `account-kit:admission:grant-invitation` (export `adonisjs-account-kit/admission/commands`).
- `account-kit:admission:bootstrap <email> --role <role>` (#518): an operator invitation whose new
  account lands approved, with `--cancel`. Only the invitation it issued claims the approval. The
  `account_admissions` stub makes `user_id` nullable and adds `bootstrap_email`.
- Admission in the example application and guide (#518): `examples/api` gates `GET /api/v1/reports`
  on invitation and approval (and domain with `ACCOUNT_KIT_ADMISSION_DOMAINS`), with status,
  request and owner decision routes; invitation and export callbacks require an admitted owner.
  The packed consumer installs admission with `account-kit:admission:install`.

<details>
<summary>Pre-release candidate history</summary>

These entries record changes between unpublished candidates. They matter only to installations
that ran a candidate build.

### Added

- The developer evaluation record documents the four approved technical walkthrough tasks, outcomes, and evidence limits.
- The application-owned integration guide documents controller/service boundaries, HTTP error handling, and the agreed developer walkthrough protocol.
- `AccountKit.registration.register` (export) creates inactive accounts with trusted mapped fields, a durable activation proof, and uniform duplicate-email errors.
- `registration.availability` (required config key) selects open/closed/application admission and defaults to open in generated config; `registration.mapFields` (config key) selects trusted additional fields.
- Configured `registration.mapFields` now receives `undefined` when profile input is omitted, so required application fields can reject registration; mapped output must be a plain object.
- `passwordPolicy` (config key) applies Plus-style rules to newly established passwords with a 256-character service ceiling.
- The API example signup establishes a limited bearer token or browser session and denies protected access until verification.
- The maintained token API reference now documents bearer issuance, current-token logout, expiry, abilities, and application-owned route protection.
- Reference proof links now inspect on GET and complete on POST with no-store and no-referrer responses.
- The API reference now groups authentication and proof routes under `/api/v1/auth` and protected account routes under `/api/v1/account`; the previous `/account-kit` example paths have no aliases.
- The reference profile PATCH updates configured fields and pending email through the public profile operation, including inactive-address correction and credential revocation.
- Reference account errors now use stable JSON and JSON:API envelopes while Vine validation retains its 422 response.
- Bad-login errors in the API reference now return 401 with the same generic response for absent, wrong-password, restricted, and passwordless accounts.
- Optional managed Google and GitHub social endpoints provide provider redirects and callbacks, safe identity management, recent proof, and one-use PKCE handoff under the selected guard.
- Pillar-five setup records selected provider credential references and callback URLs, generates Ally wiring, and reports social activation and retirement prerequisites.
- Optional `adonisjs-account-kit/http` entry provides explicitly registered managed JSON routes, selected-guard adapters, route exclusions, validators, safe responses, and shared protection for application-owned routes.
- `account-kit:setup` (command) previews, validates, applies, replays, and diagnoses six-pillar onboarding choices in `config/account_kit_setup.json` (file).
- The API example adds application-owned Google and GitHub social routes for both selected guards, with client and session PKCE handoff, required-field continuation, proof-protected linking, and account methods.
- Phase 2 social identity proceeds under decision D06 (issue #14), which approves the Google and GitHub providers; issue #57 tracks the phase. Phase 2 remains separately released from Phase 1.
- Optional Google and GitHub social identity services add safe linking, provider email verification, recent proof, relationship notices, and one-time PKCE handoff.
- `socialAuthentication.unlink` is a credential change with the `social_unlink` operation: it advances the credential revision in the unlink transaction, ending sessions and tokens established through the removed provider (and the caller's own), and runs `onCredentialsChangedTransaction` and `onCredentialsChanged`.
- Provider-only recent proof requires separately verified authentication-time evidence; the maintained Google and GitHub Ally adapters do not supply it, so social-only accounts use password reset followed by password re-entry for sensitive changes.
- `AccountKit.authentication` adds named session or opaque-token login, failed-attempt limits, safe current-account access, and current-credential logout.
- `authentication.changeRestriction` records package-managed access-policy changes and revokes credentials through the selected guard policy.
- `users.credentials_changed_at` (column) invalidates existing browser sessions and login attempts using superseded account evidence.
- The API example provides session CSRF bootstrap, browser logout, and selected-guard access middleware for protected routes.
- The session reference makes CSRF bootstrap responses non-cacheable and documents browser setup and application-route revocation.
- Inactive accounts may correct an unconfirmed email through the limited credential gate while verified routes still reject them.
- The API example checks token abilities before sending invitations and returns `missing_ability` for a token without permission.
- Read-only activation and email-change proof inspection methods check current account state without consuming a link.
- `emailPasswordManagement.updateProfile` writes only mapped registration fields and optional pending email under one current-password-protected transaction.

- Maintained account email templates and AdonisJS Mail `sendLater` callbacks for action links and credential notices.
- Trusted configured-origin action links with base-path preservation and production HTTPS checks.
- Explicit `delivery` classification and notification readiness checks for transport, destinations, and application-owned durable delivery.
- `users.unverified_email` (column) records a pending address; active state follows the confirmed/pending pair.
- `email_verification_tokens` (table) stores hashed, expiring, single-use activation and email-change proofs.
- `social_identities` (table) stores unique provider subjects and user-linked identity metadata without credentials.
- `tokenSecretLength` (config key) defaults to 40 bytes.
- An isolated packed service-only consumer check covers compilation and startup on both databases without backend-only dependencies.

- Password reset, email verification, invitations, password changes, and verified email changes with
  package-owned transactions and application callbacks.
- A maintained lazy Lucid adapter that derives the model table, validates the physical `id` key
  and default connection, uses model save hooks for password hashing, and maps registration data
  through an explicit trusted callback.
- Optional capability selection, namespaced HMAC limiter keys, invitation-specific budgets, and
  paged invitation listing.
- Transactional credential-change callbacks, credential notices, and safe lifecycle events.
- A fifth configure migration for the SQLite package transaction-lock table.
- Bounded expired-token pruning through an explicit Ace command; pruning is not scheduled
  automatically.

### Changed

- Interactive setup now starts from valid saved choices, keeps applicable values when answers are blank, and explains when it falls back to safe defaults.
- `emailVerification.complete({ token })` → `emailVerification.complete({ token, password })` (export contract) for inactive account claims; the claim replaces the earlier password and invalidates earlier credentials.
- `GET /account-kit/verification/:token` → `POST /account-kit/verification/:token` (API example route) with password and confirmation in the body.
- The API example's password validator maximum changes from 128 to 256 characters to match the service ceiling.
- `passwordPolicy.minScore` (config key) now scores password length and character variety, and its TypeScript type is `0 | 1 | 2 | 3 | 4`.
- `emailVerification` (adapter capability contract) requires `UsersAdapter.setPassword` to replace an earlier password during inactive activation.
- The generated `enabled` (config key) and the runtime default omit invitations; applications opt in explicitly.
- Password and confirmed-email changes and password resets now delete all user access tokens transactionally in token mode or advance the browser-session revision in session mode.
- Repeated activation or same-pending-address requests within one minute preserve the existing live proof and acknowledgement without another message.
- Inactive-account email replacement now sends an activation link that requires a fresh password to claim the account.

- `UsersAdapter.create({ email, password, emailVerifiedAt, registrationData? })` → `UsersAdapter.create({ email, unverifiedEmail, password, registrationData? })` (export contract).
- `AccountUser.emailVerifiedAt` authorization state → `AccountUser.unverifiedEmail` confirmed/pending authorization state (export contract); the timestamp remains audit metadata.
- `UsersAdapter.setUnverifiedEmail` (export contract) is required for pending-address writes.
- `UsersAdapter.markEmailVerified` (export contract) now clears `unverifiedEmail` while recording the audit timestamp.
- Email-verification-only configuration no longer requires `UsersAdapter.setEmail` (adapter capability contract).
- `PruneCounts.emailChanges` → `PruneCounts.emailVerifications` (export property).
- `emailVerification.complete` return type `'verified' | 'already_verified'` → `'verified'` (export contract); replay now rejects an invalid proof.
- `users.password NOT NULL` → `users.password NULL` (column), allowing no local password.
- `password_reset_tokens.user_id` → `password_reset_tokens.tokenable_id` (column).
- `password_reset_tokens.token_hash` → `password_reset_tokens.hash` (column).
- `account_email_changes` → `email_verification_tokens` (table) for pending email-change proofs.
- Repeatable encrypted activation link → stored, hashed, one-use activation proof (service contract).
- An inactive account's email change now updates both confirmed and pending addresses and invalidates the prior proof (service contract).
- Password reset and password change now cancel a distinct pending email change in the same transaction (service contract).
- Inactive-account email changes now run the configured credential revocation hook when the confirmed address changes, transactionally or after commit (service contract).
- Activation completion still delivers `verification.completed` after a committed transaction cleanup failure, then reports the committed fault.

- `recovery (capability)` → `passwordReset` (config key).
- `verification (capability)` → `emailVerification` (config key).
- `credentials (capability)` → `emailPasswordManagement` (config key).
- `AccountKit.recovery` → `AccountKit.passwordReset` (export).
- `AccountKit.verification` → `AccountKit.emailVerification` (export).
- `AccountKit.credentials` → `AccountKit.emailPasswordManagement` (export).
- `RecoveryRequestInput` → `PasswordResetRequestInput` (export).
- `RecoveryInspectInput` → `PasswordResetInspectInput` (export).
- `RecoveryResetInput` → `PasswordResetCompleteInput` (export).
- `CredentialsChangePasswordInput` → `ChangePasswordInput` (export).
- `CredentialsRequestEmailChangeInput` → `RequestEmailChangeInput` (export).
- `CredentialsCompleteEmailChangeInput` → `CompleteEmailChangeInput` (export).
- `urls.recovery` → `urls.passwordReset` (config key).
- `urls.verification` → `urls.emailVerification` (config key).
- `notify.recovery` → `notify.passwordResetProvision` (config key).
- `notify.passwordReset` → `notify.passwordResetCompleted` (config key).
- `notify.verification` → `notify.accountActivationProvision` (config key).
- `notify.invitation` → `notify.invitationProvision` (config key).
- `notify.emailChangeConfirm` → `notify.emailChangeProvision` (config key).
- `onRecoveryIssuedTransaction` → `onPasswordResetIssuedTransaction` (config key).
- `recovery.requested` → `password_reset.requested` (event).
- `ttl` → `expiresIn` (config key).
- `ttl.recovery` → `expiresIn.passwordReset` (config key).
- `ttl.verification` → `expiresIn.emailVerification` (config key).
- `ttl.invitation` → `expiresIn.invitation` (config key).
- `ttl.emailChange` → `expiresIn.emailChange` (config key).
- `account_recovery_tokens` → `password_reset_tokens` (table).
- `requestRecovery` → `requestPasswordReset` (export).
- `inspectRecovery` → `inspectPasswordReset` (export).
- `resetRecovery` → `completePasswordReset` (export).
- `AccountRecoveryTokenSchema` → `PasswordResetTokenSchema` (export).
- `src/recovery.ts` → `src/password_reset.ts` (file).
- `stubs/migrations/create_account_recovery_tokens.stub` → `stubs/migrations/create_password_reset_tokens.stub` (file).
- `*_account_kit_create_account_recovery_tokens.ts` → `*_account_kit_create_password_reset_tokens.ts` (file).
- `examples/api/upgrade/baseline_account_kit.ts` → `examples/api/upgrade/baseline_account_kit.stub` (file).
- `tests/recovery.spec.ts` → `tests/password_reset.spec.ts` (file).

- `recovery (package keyword)` → `password-reset` (doc).
- `verification (package keyword)` → `email-verification` (doc).
- `Account recovery / credential changes (package description)` → `Password reset / email and password management` (doc).
- `Recovery (flow terminology)` → `Forgot password / password reset` (doc).
- `MINIMUM_STAGE recovery-requested` → `MINIMUM_STAGE password-reset-requested` (doc).
- `MINIMUM_STAGE verification-send-complete-verified-replay` → `MINIMUM_STAGE email-verification-send-complete-verified-replay` (doc).
- `MINIMUM_PUBLIC_OPERATIONS: recovery` → `MINIMUM_PUBLIC_OPERATIONS: passwordReset` (doc).
- `MINIMUM_PUBLIC_OPERATIONS: verification` → `MINIMUM_PUBLIC_OPERATIONS: emailVerification` (doc).

- Configuration requires a stable limiter secret of at least 32 bytes. Applications should use a
  stable `APP_KEY` shared by instances using the same limiter store. Secret rotation resets limiter
  buckets.
- `limiterSecret` accepts an AdonisJS `Secret` as well as a string, so the config passes
  `env.get('APP_KEY')` without `.release()`. The stub and examples do this.
- `onCredentialsChangedTransaction(user, context, trx)` is the transaction-aware credential
  revocation hook. It is mutually exclusive with the legacy post-commit
  `onCredentialsChanged(user, context)` hook.
- Password reset notification failures remain generic at the HTTP boundary. A failed post-commit effect
  can be reported with `committed: true`; the database transaction has already committed.
- Configure accepts `--users-table` and `--user-id-type` (`integer`, `string`, or `uuid`) for newly
  generated migrations. Existing generated config and migration files are not rewritten.

### Fixed

- Setup asks only mail and destination questions required by the selected email flows.
- Setup readiness checks resolve selected origin values from AdonisJS environment files while keeping process values first and reporting unsafe assignments without exposing their contents.
- Package archives exclude private planning and review documents while retaining public docs and examples.
- Installed-consumer upgrade checks preserve an outstanding password-reset proof through the table rename and verify one-time redemption.
- Minimum-consumer diagnostic markers use the current password-reset and email-verification vocabulary.
- Email-change requests and completions, invitation sends and invitation acceptance now run their
  notices, link deliveries, legacy credential callbacks and lifecycle events when the transaction
  commits but connection cleanup or a commit listener then fails. The operation still reports
  `PostCommitError` with `committed: true`.
- Invitation resend and revoke now run their link delivery and lifecycle event after the same kind
  of committed cleanup fault, matching the other invitation operations.
- The Drizzle and Prisma users adapters now forward `delete`, so account deletion no longer fails
  with `users.delete must be a function`.

### Integration notes

- Registration attributes are untrusted. Applications must map only validated profile data in
  `mapRegistrationData`; identity, email, password, verification, and role fields remain controlled
  by the adapter and account operation.
- Enabled capabilities default to password reset, email verification, and email/password
  management; registration and invitations require explicit opt-in. When supplying a subset, configure only the
  callbacks required by those capabilities; calling a disabled operation fails explicitly.
- Current evidence is tracked in [verification](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/main/docs/maintainers/verification.md).

</details>
