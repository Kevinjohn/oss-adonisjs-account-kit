# Decisions

## Account Admission

[Account Admission](https://github.com/Kevinjohn/oss-adonisjs-account-admission) owns admission
policy, route middleware, approval commands, and the `account_admissions` table. The table schema
stays compatible with Account Kit 0.10.0. The companion uses public Account Kit APIs for
authentication, user lookups and locking, timestamp handling, and transactional invitation issuance.

## Departures

1. VOC-1. `authentication.sessions.*`, the `sessions.revoked` and `sessions.revoked_all` events, `SessionsRevokedContext`, `E_ACCOUNT_KIT_SESSION_NOT_FOUND`, `E_ACCOUNT_KIT_INVALID_SESSION`, the `'sessionManagement'` capability, `onSessionsRevokedTransaction`, and `PasswordLoginInput.sessionLabel` name every place a user is signed in "sessions", including access-token rows under the access-token strategy. The names stay as they are.
2. IMP-6 (#1071). `src/setup/migration_source.ts` constructs a bare `Application` rooted at the package stubs to render migration templates, because setup does not boot the host application and must not read its stubs. `IgnitorFactory().createApp()` would replace the global `@adonisjs/core/services/app` during `node ace account-kit:setup`.
3. VOC-1. `AuthenticationGuard.establish` and `AuthenticationGuard.terminate` (`src/types_authentication.ts`) and their implementations in `src/http/managed_session_request_guard.ts` are not named `login` and `logout`, because the same contract member also issues and revokes access tokens under the `access_tokens` strategy, and `logout` ends only the current session (VOC-1). The names stay as they are.
4. VOC-3. `BreachedPasswordPolicy` and the `passwordPolicy` configuration keys (`src/types_configuration.ts`), and the persisted `SetupChoices.policy` group (`src/setup/types.ts`, read strictly by `src/setup/parse.ts`), use "policy" for password rules and setup settings, not a Bouncer policy. Renaming them would break every application config and every saved `config/account_kit_setup.json`, whose version 1 format keeps the `policy` key (`docs/reference/setup-choices.md#policy`). The names stay as they are.
5. IMP-6 (#1282). `src/http/stale_browser_session_middleware.ts` resolves `account_kit.manager` from `@adonisjs/core/services/app`'s container instead of importing `services/main`, as `src/auth/session_guard.ts` does. An application that boots once gets the same kit either way. `services/main` keeps the kit of the first application booted after it is imported, so in a process that boots more than one application, such as this package's test suite with one per group, the middleware would revoke through a closed application's kit.
