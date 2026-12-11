# US-ACCOUNT-72 — Clear a stale browser session

As an application developer, I want the browser session cleared when its stored sign-in is no longer accepted so that downstream routes can handle the request without stale session state.

**Status:** Current with the opt-in stale browser session middleware
**Access:** Session authentication must name an `accountKitSessionGuard`. Use a protected server-side session store.
**Entry:** Add `@kevinjohn/adonisjs-account-kit/middleware/stale_browser_session` to `router.use` after session middleware and `initialize_auth_middleware`.
**Documentation:** [Account Kit session guard](../docs/guide/authentication.md#account-kit-session-guard)
**Source:** [Stale browser session middleware](../src/http/stale_browser_session_middleware.ts)
**Coverage:** [Middleware tests](../tests/stale_browser_session_middleware.spec.ts)

## Acceptance criteria

- The middleware leaves unsigned requests and accepted sign-ins alone. When the request contains the guard's session entry, it checks that sign-in. Later guard checks in the same request reuse the verdict; SQLite checks can take the writer lock.
- A rejected sign-in with a usable account ID and previous handle removes the matching account's registry row if present. Session termination clears the session and regenerates its ID, retaining the managed last-used method when present. Without a usable ID or handle, termination still runs.
- The middleware continues the request after successful cleanup. Host middleware and routes decide whether to serve public content, refuse access or send the browser to sign in again.
- A different guard or missing middleware fails configuration. Unexpected check and revocation failures propagate. A termination failure after registry deletion can be a committed failure.

## User flow

```mermaid
flowchart TD
  A["Browser opens a route after the host enables session cleanup"] --> B{"Does the browser carry a sign-in?"}
  B -->|No| C["Continue as signed out"]
  B -->|Yes| D{"Is the existing sign-in still accepted?"}
  D -->|Yes| E["Continue with the existing sign-in"]
  D -->|No| F{"Does stale-session cleanup finish?"}
  F -->|Yes| G["Continue signed out; follow the route response and sign in again when eligible"]
  D -->|Unexpected check failure| H["Request fails"]
  F -->|No| H
```

## Code flow

```mermaid
flowchart TD
  A["StaleBrowserSessionMiddleware.handle resolves Kit configuration and the selected Auth guard"] --> B{"AccountKitSessionGuard and session available?"}
  B -->|No| X["Throw configuration error"]
  B -->|Yes| C{"Guard sessionKeyName entry present?"}
  C -->|No| Z["Call next"]
  C -->|Yes| D["Await guard.check; reuse the request verdict on later checks"]
  D -->|Accepted| Z
  D -->|Unexpected failure| Y["Propagate request error"]
  D -->|Refused| E["Resolve account_kit.manager; obtain forRequest adapter and available current evidence"]
  E --> F{"Usable account ID and previous handle?"}
  F -->|Yes| G["revokeCredential locks account and deletes matching registry row if present"]
  F -->|No| H["Call adapter.terminate"]
  G -->|Confirmed commit| H
  G -->|Failure before confirmed commit| Y
  H --> I["Request adapter clears and regenerates session and carries managed method across"]
  I -->|Success without a committed fault| Z
  I -->|Prior committed fault| Y
  I -->|Termination failure| Y
```

**Code references:** [middleware](../src/http/stale_browser_session_middleware.ts), [guard and request adapter](../src/auth/session_guard.ts), [credential revocation](../src/authentication.ts), [session termination](../src/http/managed_session_request_guard.ts)
