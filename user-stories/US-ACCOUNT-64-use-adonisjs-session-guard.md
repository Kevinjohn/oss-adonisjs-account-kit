# US-ACCOUNT-64 — Use the Account Kit guard with AdonisJS Auth

As an application developer, I want AdonisJS Auth middleware to use Account Kit's session checks so that application routes can read `auth.user` and refuse revoked sign-ins.

**Status:** Current, opt-in since 0.6.0
**Access:** Requires the optional `@adonisjs/auth` 10 peer, AdonisJS session middleware and Account Kit session authentication. Use the same guard name in Auth and Account Kit. The request helpers require a revocable server-side session marked by `protectManagedSessionConfig(provider, { verifyStore })`.
**Entry:** In `config/auth.ts`, configure `accountKitSessionGuard({ provider })` from `@kevinjohn/adonisjs-account-kit/auth` and select it in Auth middleware.
**Documentation:** [Account Kit session guard](../docs/guide/authentication.md#account-kit-session-guard)
**Source:** [Auth export](../src/auth/main.ts), [guard implementation](../src/auth/session_guard.ts)
**Coverage:** [Guard tests](../tests/session_guard.spec.ts), [stale browser session middleware tests](../tests/stale_browser_session_middleware.spec.ts), [Japa `loginAs` HTTP test](../tests/session_guard_login_as.spec.ts), [package export tests](../tests/package_exports.spec.ts)

## Acceptance criteria

- `provider` is an AdonisJS session user provider or its configuration provider. Its original user model must expose a string or number `id` that matches the provider’s user ID and the Account Kit adapter’s account ID. The guard disables remember-me tokens. Use `auth.use(name).forRequest()` with Account Kit login and logout to establish and end Account Kit session data.
- Concurrent calls to `authenticate()` and `check()` on the same request wait for one in-flight verification. Auth sets the signed-in model as `auth.user`, marks the guard authenticated and emits `session_auth:authentication_succeeded` after the revision, tracked handle and expiry when enabled, and account access policy pass. This applies the [current-account deadline checks](US-ACCOUNT-39-current-account.md), including the configured absolute expiry for tracked sessions. A failed Account Kit session check clears the guard's authenticated state and exposes `E_UNAUTHORIZED_ACCESS` for `E_ACCOUNT_KIT_INVALID_SESSION`. Other failures propagate.
- `auth.use(name).current()` returns trusted `CurrentAccountInput` for `authentication.current` or `withCurrent`. It includes a live sign-in handle when session management is enabled. Use a separate active-account check when the route requires one.
- With Japa's Auth and session client plugins, `loginAs(user)` uses `authenticateAsClient(user)` to create a new session sign-in. It checks account existence and `canAccess` before issuing session data, and creates a registry row when session management is enabled.
- Opt-in `StaleBrowserSessionMiddleware` from `@kevinjohn/adonisjs-account-kit/middleware/stale_browser_session`, mounted with `router.use` after `initialize_auth_middleware`, checks a request whose session holds the guard's sign-in. When the configured guard rejects it, the middleware revokes that sign-in with `authentication.revokeCredential` (deleting its registry row when it carries a handle) and clears the session before the request continues. It throws `RuntimeException` unless Account Kit authentication names an `accountKitSessionGuard`; check and revocation failures propagate.

## User flow

```mermaid
flowchart TD
 A["Configure the Account Kit session guard and apply Auth middleware"] --> B["Sign in through the application and request a protected route"]
 B --> P["Wait for the session checks, including when several parts of the application check sign-in"]
 P --> C{"Is the session still valid and the account allowed?"}
 C -->|Yes| D["Sign-in success is reported and the route can use the signed-in user model"]
 C -->|No| E["Route refuses the request; sign in again if eligible"]
 F["In a test, request sign-in with loginAs"] --> J{"Can the account sign in?"}
 J -->|No| K["Test client receives sign-in failure before sending the request"]
 J -->|Yes| L["Send the request with the new session"]
 L --> C
```

## Code flow

Scope: factory resolution, Auth integration, request adapters and test-client sign-in. See [US-ACCOUNT-39](US-ACCOUNT-39-current-account.md) for shared credential checks and [US-ACCOUNT-03](US-ACCOUNT-03-sign-in.md) and [US-ACCOUNT-04](US-ACCOUNT-04-sign-out.md) for login and logout.

```mermaid
flowchart TD
 A["accountKitSessionGuard resolver gets emitter and resolves provider"] --> B["Create AccountKitSessionGuard for request with remember-me disabled"]
 B --> C{"Auth calls authenticate directly or through check"}
 C -->|Attempt pending| P["Await the shared authentication promise"]
 C -->|Authenticated or unauthenticated| Q["Return stored user or reject with E_UNAUTHORIZED_ACCESS"]
 C -->|Prior unexpected failure| F
 C -->|First attempt| F["Start shared promise before SessionGuard emits authentication_attempted"]
 F --> M["SessionGuard checks the session and calls the wrapped provider findById"]
 M -->|No session identity or no provider user| I["SessionGuard refuses with E_UNAUTHORIZED_ACCESS"]
 M -->|Provider finds user| K["Read user.id, revision and handle; authentication.current applies US-ACCOUNT-39 checks"]
 K -->|Invalid or expired session| N["Wrapped provider returns null"]
 N --> I
 K -->|Other fault| X["Clear guard identity and authenticated state; propagate fault"]
 K -->|Accepted| O["SessionGuard sets user and isAuthenticated, emits authentication_succeeded and returns the model"]
 I --> YR["Clear guard identity and authenticated state"]
 O --> ZR["Resolve the shared attempt"]
 P -->|Verified| ZR
 P -->|Refused or other fault| AR
 X --> AR["Reject the shared attempt"]
 YR --> AR
 AR -->|check catches E_UNAUTHORIZED_ACCESS| NR["Return false from check"]
 B --> H["current or forRequest delegates to createSessionGuard for this context"]
 H --> S["Adapter asserts protected session store"]
 S -->|Store unmarked| AA["Reject current or forRequest"]
 S -->|current| T["Authenticate selected guard, mark Auth, and return credential input"]
 S -->|forRequest| R["Return establish and terminate adapter for Account Kit login and logout"]
 B --> J["authenticateAsClient uses createUserForGuard and reads getId()"]
 J --> U["Lock and load account; check canAccess and read revision"]
 U -->|Denied or missing| V["Throw E_INVALID_CREDENTIALS"]
 U --> W["establishCredential prepares session data, then rechecks under lock and records tracked sign-in if enabled"]
 W -->|Success| Y["Return session data to test client"]
 W -->|Failure| Z["Propagate issuance failure"]
```

**Code references:** [guard resolution and methods](../src/auth/session_guard.ts), [request adapter](../src/http/managed_session_guard.ts), [store protection](../src/http/session_store_protection.ts), [credential issuance](../src/credential_issuance.ts), [guard tests](../tests/session_guard.spec.ts)
