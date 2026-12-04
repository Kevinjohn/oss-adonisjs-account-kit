# Decisions

## Account Admission

[Account Admission](https://github.com/Kevinjohn/oss-adonisjs-account-admission) owns admission
policy, route middleware, approval commands, and the `account_admissions` table. The table schema
stays compatible with Account Kit 0.10.0. The companion uses public Account Kit APIs for
authentication, user lookups and locking, timestamp handling, and transactional invitation issuance.

## Departures

1. VOC-1. `authentication.sessions.*`, the `sessions.revoked` and `sessions.revoked_all` events, `SessionsRevokedContext`, `E_ACCOUNT_KIT_SESSION_NOT_FOUND`, `E_ACCOUNT_KIT_INVALID_SESSION`, the `'sessionManagement'` capability, `onSessionsRevokedTransaction`, and `PasswordLoginInput.sessionLabel` name every place a user is signed in "sessions", including access-token rows under the access-token strategy. The names stay as they are.
2. Withdrawn by #1153: `AccountKitSessionGuard` lets `@adonisjs/auth`'s `SessionGuard.getUserOrFail()` raise `E_UNAUTHORIZED_ACCESS` instead of constructing it.
3. IMP-6 (#1071). `src/setup/migration_source.ts` constructs a bare `Application` rooted at the package stubs to render migration templates, because setup does not boot the host application and must not read its stubs. `IgnitorFactory().createApp()` would replace the global `@adonisjs/core/services/app` during `node ace account-kit:setup`.
