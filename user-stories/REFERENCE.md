# Reference

See the [catalogue](README.md) for the reviewed source revision and release context. `Current` means the source exposes the journey under the stated conditions.

## Actors and boundaries

- **Account holder**: a person registering, authenticating, recovering credentials, changing settings, using invitations, or requesting account data actions. Account Kit does not supply a frontend.
- **Application**: owns user model, route mounting or controllers, validation and response design, signup eligibility, invitation authorisation, profile fields, notification delivery, application language, account-domain data and authorisation callbacks. There is no universal application role built into Account Kit.
- **Application operator**: installs/configures providers, migrations, session/auth/limiter/mail integration, enables optional capabilities, schedules pruning and uses Ace commands. Shell-only operator services are not an HTTP authorisation boundary.
- **Social provider**: configured Ally integration (currently Google/GitHub recipes) that returns provider identity to the application flow.

## Public package surface reviewed

The root export map is [`index.ts`](../index.ts). It exposes `AccountKit`, `defineConfig` and `AccountKitCallbackConfiguration`; configuration/stub setup; public account types and errors; Lucid adapter types and factory; `createAllySocialProvider`; `accountErrorResponse`; `passwordChangeRevision`; translator, prune and maintenance types; mail provision classes and URL/render/readiness helpers; and log/mail notification helpers and types. Separate public adapter factories are exported from [`src/adapters/lucid.ts`](../src/adapters/lucid.ts), [`src/adapters/sql.ts`](../src/adapters/sql.ts), [`src/adapters/drizzle.ts`](../src/adapters/drizzle.ts) and [`src/adapters/prisma.ts`](../src/adapters/prisma.ts). The testing subpaths in [`package.json`](../package.json) expose [`usersAdapterContract`](../src/testing/adapter_contract.ts) for custom adapter conformance fixtures and [`captureNotifications`](../src/testing/notifications.ts) for in-memory application-test callbacks; see US-ACCOUNT-54 and US-ACCOUNT-55 for their documented effects and limits. The `./testing` export also provides [scoped service fakes](US-ACCOUNT-69-fake-account-operation.md). These are public package actions used in application tests. The managed account, proof-header and stale browser session middleware classes have separate `./middleware/*` subpaths; see [public entry points](PATHS.md#package-entry-points). The HTTP entry point is documented in [managed HTTP](../docs/guide/managed-http.md); its route registration is opt-in.

[US-ACCOUNT-67](US-ACCOUNT-67-map-account-errors.md) covers the root error-response mapper for host routes.

The optional [AdonisJS session guard](US-ACCOUNT-64-use-adonisjs-session-guard.md) adds the `./auth` subpath. [Provider callbacks](US-ACCOUNT-65-register-provider-callbacks.md) may supply supported fields during service resolution. The [selective Ace loader](US-ACCOUNT-66-select-account-kit-commands.md) replaces the main command entry when the host needs fewer commands.

## Resolved services

The provider-backed default imports resolve their container service through `app.booted`. [`services/main`](../services/main.ts) resolves `account_kit.manager` and [`services/managed_routes`](../services/managed_routes.ts) resolves `account_kit.managed_routes`. Both use the Account Kit provider. Managed route selection is explicit in [US-ACCOUNT-29](US-ACCOUNT-29-mount-managed-routes.md).

[US-ACCOUNT-71](US-ACCOUNT-71-read-extension-account.md) covers adapter-backed lookup and row locking for trusted server-side extensions.

Resolve `AccountKitCallbackConfiguration` by class, as described in [US-ACCOUNT-65](US-ACCOUNT-65-register-provider-callbacks.md).

## Operator invitation extension

The shell journey in [US-ACCOUNT-36](US-ACCOUNT-36-use-operator-account-commands.md) calls `kit.operator.invite` without a hook. A trusted server-side extension can supply `onIssuedTransaction(invitation, trx)`. It must omit `scope` or pass `null`. [The operator service](../src/operator.ts) runs the hook after replacing the unscoped invitation in the same transaction. Hook failure rolls back the replacement. Keep the hook database-only and repeatable for SQLite retries. After commit the service runs the lifecycle follow-up. Send mode also attempts notification. Print mode returns the URL. See [operator invitation delivery](../docs/guide/operations.md).

## Managed request and response boundary

[`ManagedRoutes.register`](../src/http/route_registration.ts) mounts one named handler per selected endpoint. The public [`/http` entry](../src/http/main.ts) exports the managed route options and request, query and response contract types. On request, [`executeManagedRequest`](../src/http/managed_execution.ts) applies proof headers, enforces the Shield prerequisite on session writes and the session CSRF endpoint, resolves `kit()`, checks guard support and charges the proof-route budget where applicable. The shared wrapper reads the guard credential for limited and active endpoints. Active endpoints enforce activity unless `verificationRequired: false`; dispatch reuses a matching native guard verification when available, otherwise it calls `requireActive` or `current`. For the native adapters, [shared guard helpers](../src/http/managed_guard_helpers.ts) map native `E_UNAUTHORIZED_ACCESS` to an invalid session, require a returned user object with a string or number `id`, and let other authentication errors propagate. The [session adapter](../src/http/managed_session_guard.ts) reads the revision and tracked handle from the protected session. The [access-token adapter](../src/http/managed_token_guard.ts) reads the identifier from the authenticated user’s `currentAccessToken`. Public endpoints skip this shared check. Their own handlers can still require a current account, as in [social identity linking](US-ACCOUNT-21-link-social-identity.md) and [provider reauthentication](US-ACCOUNT-23-prove-social-action.md).

[Managed session logout](US-ACCOUNT-04-sign-out.md) can terminate a stale session and return 204 when resolution raises `E_ACCOUNT_KIT_INVALID_SESSION` and either current input was obtained or the session still carries sign-in state. An anonymous request without that state is refused. [Opt-in browser session cleanup](US-ACCOUNT-72-clear-stale-browser-session.md) runs earlier when mounted by the host. For endpoint-specific checks and results, find the relevant story in [PATHS](PATHS.md#managed-http-paths).

The [managed HTTP guide](../docs/guide/managed-http.md#inspection-never-consumes-proof) documents proof headers, retries and the 202 `{ committed: true }` acknowledgement when a full committed result is unavailable. The [error reference](../docs/reference/errors.md) documents public codes. [Public identity mapping](../src/error_identity.ts) masks invalid sessions as `E_INVALID_CREDENTIALS`, invitation management denial as invitation not found, authorisation denial as forbidden, and internal server failures as operation failed. Required password screening outages retain their own 503 code and retry message. Invalid-token codes depend on the proof kind. For a duplicate, the registration service throws the exported `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` constructor with inherited code `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED` (422, field `email`). Email-change and invitation conflicts retain `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED` (409). Default managed signup handles a duplicate as the native 422 field error with rule `unique` on `email`. With the [private signup option](US-ACCOUNT-02-create-and-verify-account.md), eligible new and duplicate requests share a generic no-store 202, including after reported committed follow-up failures. [Managed response mapping](../src/http/responses.ts) negotiates JSON or JSON:API and preserves throttle headers. The route wrapper logs mapped server errors and passes unmapped errors to the application. Endpoints with their own acknowledgement or recovery path describe it in their story.

## Managed proof submissions

Since v0.17.0, the five managed email-link flows use fixed POST paths. Read the token from the email link on the landing page and send it in the request body. Each [inspection route](PATHS.md#managed-http-paths) checks the proof without consuming it. The route wrapper excludes inspections from the committed-failure acknowledgement. Password reset, verification, magic link and email change complete on a separate POST. Invitation acceptance uses its own POST and validates the body token before invoking a host validator for the remaining fields. See the [managed handlers](../src/http/handlers_invitations.ts), [route descriptors](../src/http/routes.ts) and [action link story](US-ACCOUNT-35-configure-notifications.md).

Managed handlers also limit validation to the request body for [account export and deletion](../src/http/handlers_account_data.ts), [social password proof and unlink](../src/http/managed_social_account_handlers.ts), and [social confirmation, registration continuation and handoff redemption](../src/http/social.ts). URL query parameters cannot supply those validated fields.

## Managed password fields

The default managed JSON validators require confirmation fields alongside the service inputs: password change uses `newPasswordConfirmation` equal to `newPassword`; reset, set-password activation and invitation acceptance use `passwordConfirmation` equal to `password`. These fields belong to the HTTP schemas, not the corresponding service method signatures. Managed signup (US-ACCOUNT-02) uses `passwordConfirmation` equal to `password` in its default validator. Invitation acceptance and signup may replace their validators through managed extensions. The `registration.register` service does not take a confirmation argument.

The default managed validators and OpenAPI schemas use bounds of 8 to 256 Unicode code points. The service applies its configured policy within those bounds. Existing-password proof and sign-in use separate rules. For new passwords, see [configure password screening](US-ACCOUNT-70-configure-password-screening.md) for the opt-in checks, affected actions and failure policy.

## Example application journeys

The [API routes](../examples/api/start/routes.ts) demonstrate application-owned session and access-token controllers. Their paths and response shapes can differ from [managed HTTP](PATHS.md#managed-http-paths). The API example's OAuth, invitation, protected profile and reports endpoints illustrate host integration; the app's reports are an example of [requiring an active account](US-ACCOUNT-40-require-active-account.md).

The [Hypermedia](../examples/hypermedia/start/routes.ts), [Inertia React](../examples/inertia-react/start/routes.ts) and [Inertia Vue](../examples/inertia-vue/start/routes.ts) examples mount comparable browser account journeys. Account creation, password recovery, email verification, sign-in and sign-out, account status, and profile, email and password settings illustrate the corresponding service stories. [Cancelling a pending email change](US-ACCOUNT-75-cancel-pending-email-change.md) has its own form and redirect. The examples explicitly choose path placement for their email-link landing pages; managed proof inputs still use the fixed body-based endpoints above.

## Source map

US-ACCOUNT-59 records the public `auth.methods` discovery route; its visitor-local hint rules are described in [managed social routes](../docs/guide/managed-social.md#last-used-method).

- Authentication includes current, requireActive, withCurrent and currentInTransaction, caller-authorised inspectAccountAccess, host-authorised changeRestriction, login-method retirementImpact, login and logout in [src/authentication.ts](../src/authentication.ts); target snapshots are implemented in [src/account_access_inspection.ts](../src/account_access_inspection.ts), and the read-only retirement inventory in [src/login_method_retirement.ts](../src/login_method_retirement.ts).
- Core account services and configuration: [`src/account_kit.ts`](../src/account_kit.ts), [`src/config.ts`](../src/config.ts), [`src/types.ts`](../src/types.ts), [`src/errors.ts`](../src/errors.ts).
- Password reset [`src/password_reset.ts`](../src/password_reset.ts), registration/verification [`src/registration.ts`](../src/registration.ts), authentication [`src/authentication.ts`](../src/authentication.ts), password [`src/change_password.ts`](../src/change_password.ts), email/profile [`src/profile_update.ts`](../src/profile_update.ts) and [`src/email_change.ts`](../src/email_change.ts), invitations [`src/invitations.ts`](../src/invitations.ts) and [`src/invitation_management.ts`](../src/invitation_management.ts).
- Optional capabilities: magic link [`src/magic_link.ts`](../src/magic_link.ts), session management [`src/session_management.ts`](../src/session_management.ts), export/deletion [`src/account_export.ts`](../src/account_export.ts) and [`src/account_deletion.ts`](../src/account_deletion.ts), social identity [`src/social_identity.ts`](../src/social_identity.ts) and HTTP callback [`src/http/social.ts`](../src/http/social.ts).
- HTTP integration and route contracts: [`src/http/managed.ts`](../src/http/managed.ts), [`src/http/`](../src/http/), [endpoint reference](../docs/reference/endpoints.md), [OpenAPI generator](../src/http/openapi.ts).
- Package installation: [`configure.ts`](../configure.ts), exported as `configure` from [`index.ts`](../index.ts), writes the config, migrations, provider and command registration (US-ACCOUNT-60).
- Operator commands: [`commands/`](../commands/) includes setup, doctor, retirement impact, prune, invite, reset-link, and OpenAPI, all in the one `./commands` loader.
- Adapters and notification integrations: [`adapters/`](../src/adapters/), [`src/notifications.ts`](../src/notifications.ts), [`src/log_notifications.ts`](../src/log_notifications.ts).
- User documentation: [feature overview](../docs/guide/features.md), [guide index](../docs/README.md), [reference index](../docs/reference/README.md), and examples in [`examples/`](../examples/).

`Current` means source exposes a journey when enabled/configured; it is not a runtime test result. Capabilities such as magic link, session management, account data, social auth, OpenAPI, and managed routes require explicit setup. The catalogue uses the six availability definitions and maintenance rules in the portable [TEMPLATE](TEMPLATE.md).

The [managed HTTP paths](PATHS.md) identify the story for every route. [US-ACCOUNT-63](US-ACCOUNT-63-share-transaction-helpers.md) covers the public transaction subpath shared with consuming packages.

## Access-token provider scope

Configure `authentication.tokenType` to match the native provider, with `auth_token` as the default. `TokenId` (`number | string`) identifies an access-token row, while `UserId` identifies its owner. The native guard verifies the bearer value and expiry. Account Kit uses both the account ID and provider type when rechecking the submitted token ID, listing or revoking sign-ins, and reading exported token metadata; numeric ID collisions do not replace the owner check. See [authentication configuration](../src/config_authentication.ts), [`TokenId` and `UserId`](../src/types_foundation.ts), [token owner scope](../src/access_token_owner.ts) and the [access-token recipe](../docs/recipes/access-tokens.md).
