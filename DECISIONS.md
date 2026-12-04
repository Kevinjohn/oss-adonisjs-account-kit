# Decisions

## Account Admission

[Account Admission](https://github.com/Kevinjohn/oss-adonisjs-account-admission) owns admission
policy, route middleware, approval commands, and the `account_admissions` table. The table schema
stays compatible with Account Kit 0.10.0. The companion uses public Account Kit APIs for
authentication, user lookups and locking, timestamp handling, and transactional invitation issuance.

## Departures

1. VOC-1. `authentication.sessions.*`, the `sessions.revoked` and `sessions.revoked_all` events, `SessionsRevokedContext`, `E_ACCOUNT_KIT_SESSION_NOT_FOUND`, `E_ACCOUNT_KIT_INVALID_SESSION`, the `'sessionManagement'` capability, `onSessionsRevokedTransaction`, and `PasswordLoginInput.sessionLabel` name every place a user is signed in "sessions", including access-token rows under the access-token strategy. The names stay as they are.
2. PKG-31, PKG-47. `AccountKitSessionGuard` extends `@adonisjs/auth/session`'s `SessionGuard` and throws `@adonisjs/auth`'s `errors.E_UNAUTHORIZED_ACCESS` from `authenticate()` when a session fails Account Kit checks, because `SessionGuard.check()` and AdonisJS auth middleware catch `E_UNAUTHORIZED_ACCESS` as part of the `@adonisjs/auth` guard contract.
3. IMP-6 (#1071). `src/setup/migration_source.ts` constructs a bare `Application` rooted at the package stubs to render migration templates, because setup does not boot the host application and must not read its stubs. `IgnitorFactory().createApp()` would replace the global `@adonisjs/core/services/app` during `node ace account-kit:setup`.
4. **Aligning (#1140)** — PKG-31. `RegistrationEmailAlreadyRegisteredException` (`src/errors.ts`) has its own raw code, `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED`, for the cause its parent `EmailAlreadyRegisteredException` already names (an address that already has an account), because registration answers 422 with `field: 'email'` while the parent answers 409, and 0.10.0 published the split as a breaking change. #1140 brings it in line by giving the subclass its parent's code in a breaking release.
5. **Aligning (#1141)** — PKG-47. `CapabilityDisabledException` (`E_ACCOUNT_KIT_CAPABILITY_DISABLED`, `src/errors.ts`) is an Account Kit exception, not a core `RuntimeException`, although a call to a capability that is not in `enabled` is wrong use by the application's developer. It is thrown at `src/config.ts`, `src/account_kit.ts`, `src/authentication_config.ts` and `src/session_management.ts`. Companion packages detect it with `instanceof errors.E_ACCOUNT_KIT` (Account Admission's operator commands), which a rebase would turn false. #1141 brings it in line.
6. VOC-1. `AuthenticationGuard.establish` and `AuthenticationGuard.terminate` (`src/types_authentication.ts`) and their implementations in `src/http/managed_session_request_guard.ts` are not named `login` and `logout`, because the same contract member also issues and revokes access tokens under the `access_tokens` strategy, and `logout` ends only the current session (VOC-1). The names stay as they are.
7. VOC-3. `BreachedPasswordPolicy` and the `passwordPolicy` configuration keys (`src/types_configuration.ts`), and the persisted `SetupChoices.policy` group (`src/setup/types.ts`, read strictly by `src/setup/parse.ts`), use "policy" for password rules and setup settings, not a Bouncer policy. Renaming them would break every application config and every saved `config/account_kit_setup.json`, whose version 1 format keeps the `policy` key (`docs/reference/setup-choices.md#policy`). The names stay as they are.
