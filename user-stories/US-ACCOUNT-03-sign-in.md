# US-ACCOUNT-03 — Sign in with configured credentials

As an existing account holder, I want to sign in with email and password so that I can receive the configured session or access token.

**Status:** Current
**Access:** Credentials and the `canAccess` decision must pass; limiter budgets apply. Account Kit does not require an active account for password login. The host may enforce activation in `canAccess` or with `requireActive` on protected routes.
**Entry:** Host calls `authentication.login(input, guard)` or mounts `auth.login` (POST `auth/login`). An application using `accountKitSessionGuard` may obtain its request adapter with `ctx.auth.use(name).forRequest()`.
**Documentation:** [authentication.md](../docs/guide/authentication.md)
**Source:** [`src/authentication.ts`](../src/authentication.ts), [managed token credential type](../src/http/guard_types.ts), [`TokenId`](../src/types_foundation.ts)
**Coverage:** [`tests/authentication.spec.ts`](../tests/authentication.spec.ts), [`tests/authentication_throttle.spec.ts`](../tests/authentication_throttle.spec.ts)

## Acceptance criteria

- **Inputs and result:** `authentication.login({ email, password, clientKey, sessionLabel? }, guard)` returns the safe current account and issued credential through the configured guard. `sessionLabel` is untrusted display text truncated to 255 characters; the guard strategy and access policy are configured by the host.

- The maintained managed token adapter requires a usable token identifier and a releasable bearer value. A malformed result raises an adapter contract error. On bearer release failure the adapter attempts to delete the new token and preserves both failures in an `AggregateError` if cleanup fails too. Host guard adapters own their issuance contract. See [guard contract cases](../tests/managed_guard.spec.ts).
- Managed access-token IDs use the public `TokenId` type (`number | string`), separate from the account's `UserId`. A token ID is checked with its account owner and configured provider type when the account or credential is resolved.
- If the `canAccess` decision or the maintained adapter's token result violates its contract, the managed route logs the mapped failure and returns a generic 500 with `E_ACCOUNT_KIT_OPERATION_FAILED`.
- Managed login validates `email` and `password`, takes the client key from the request IP and the label from `User-Agent`, and returns 200 with the represented account. The access-token strategy also returns the bearer `token`. The session strategy establishes browser session state.
- A new tracked browser session starts its [idle and optional absolute expiry](../docs/guide/signed-in-devices.md#configuration) at sign-in. From v0.14.0, access tokens default to a one-hour lifetime and no abilities. A host can supply a finite lifetime and named abilities, delegate expiry to its provider, or allow wildcard abilities explicitly. See the [token guard requirements](../docs/guide/authentication.md#token-guard-requirements) for release availability.

## User flow

```mermaid
flowchart TD
 A["Person submits email and password"] --> M{"How did the app handle the input?"}
 M -->|Managed field validation fails| N["Show a field error"]
 M -->|Host supplies malformed service input| N0["Host handles generic credential refusal"]
 M -->|Accepted input| L{"Do both attempt budgets allow the request?"}
 N --> A
 N0 --> A
 L -->|No| L0["Wait before trying again. Managed login returns 429."]
 L -->|Yes| B{"Are credentials and access decision accepted?"}
 B -->|No| C["Show generic login refusal. The attempt remains charged."]
 C --> A
 B -->|Yes| E{"Session or token established?"}
 E -->|Browser session| D["Continue with the browser session"]
 E -->|Bearer token| DT["Receive a token for later requests"]
 E -->|No| F["Report sign-in failure"]
```

## Code flow

```mermaid
flowchart TD
  U["Managed auth.login passes shared request checks and validates the payload"] -->|Valid: pass IP, User-Agent and request guard| A["authentication.login"]
  U -->|Request or validation refused| UR["Return the managed request or validation error"]
  V["Host calls with configured guard adapter"] --> A
  A --> M["Require matching configured guard and well-formed input"]
  M -->|Malformed input or guard refusal| MR["Propagate service refusal before reserving attempts"]
  M --> B["Reserve client budget then identity budget; release client reservation if identity reservation fails"]
  B -->|Budget exhausted| BR["Propagate throttle error. Managed route returns 429."]
  B --> C["Transaction finds candidate, locks account and verifies current email, password and canAccess"]
  C -->|Invalid credentials| E["Keep failed-attempt budgets, block identity when exhausted and wait for timing floor"]
  C -->|Unexpected verification error| EE["Release both reservations and propagate"]
  C -->|Accepted| R["Release client reservation and clear identity failures"]
  R --> S{"establishCredential strategy?"}
  S -->|Session| SS["guard.establish sets verified revision and a fresh handle when tracking is enabled"]
  S -->|Access tokens| ST["guard.establish receives resolved abilities and expiry, plus any label"]
  ST -->|Managed token adapter| SP["ManagedTokenRequestGuard.establish calls accessTokens.create with resolved abilities and omits expiry for provider delegation"]
  SP --> F
  SS --> F["Locked transaction rechecks revision, email and canAccess"]
  ST -->|Host token adapter| F
  F -->|Tracked session| FS["recordSession stores sign-in time and idle expiry capped by any absolute deadline; delete any replaced registry row"]
  F -->|Untracked session or token| G["Return account and credential; managed handler returns strategy-specific 200"]
  FS --> G
  SS -->|Establishment throws| I
  ST -->|Host adapter throws| IR
  SP -->|Managed token adapter fails| IR["Propagate the adapter's failure. Account Kit has no returned token to terminate."]
  F -->|Recheck fails| I
  FS -->|Registry write fails| I
  I["Attempt guard termination for the session or returned token. Propagate failure."] -->|Cleanup also fails| J["Aggregate issuance and cleanup errors"]
```

**Code references:** [implementation](../src/authentication.ts), [`TokenId` and `UserId`](../src/types_foundation.ts), [managed token credential contract](../src/http/guard_types.ts), [`tests/authentication.spec.ts`](../tests/authentication.spec.ts), [`tests/authentication_throttle.spec.ts`](../tests/authentication_throttle.spec.ts), [managed login](../src/http/handlers_authentication.ts), [credential issuance](../src/credential_issuance.ts), [tracked session expiry](../src/session_tracking.ts), [token defaults](../src/config_authentication.ts), [managed token issuance](../src/http/managed_token_request_guard.ts), [session guard adapter](../src/auth/session_guard.ts), [access decision contract](../src/account_access_decision.ts), [managed error mapping](../src/http/managed.ts)
