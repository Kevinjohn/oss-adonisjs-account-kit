# US-ACCOUNT-39 — Read the current account

As a signed-in account holder, I want the application to check my current account so that it can show safe identity and activation state.

**Status:** Current when authentication is configured
**Access:** The host passes identifiers from its authenticated guard; Account Kit validates credential revision and sign-in state.
**Entry:** Host calls `authentication.current({ userId, revision?, tokenId?, sessionHandle? })`.
**Documentation:** [Authentication](../docs/guide/authentication.md)
**Source:** [`src/authentication.ts`](../src/authentication.ts), [`CurrentAccountInput`](../src/types_authentication.ts), [`TokenId`](../src/types_foundation.ts), [`src/session_expiry.ts`](../src/session_expiry.ts)
**Coverage:** [`tests/authentication.spec.ts`](../tests/authentication.spec.ts)

## Acceptance criteria

- `CurrentAccountInput` includes `userId` and the strategy-specific credential data: an explicit `revision` (initially `null`) for session guards, plus `sessionHandle` when session management is enabled, or a `TokenId` (`number | string`) for access-token guards. `current` returns only id, email, unverifiedEmail, hasPassword and active.
- A missing account, stale revision, invalid sign-in row or denied `canAccess(user, trx)` produces `E_ACCOUNT_KIT_INVALID_SESSION`. An invalid decision value raises `E_ACCOUNT_KIT_INVALID_ACCESS_DECISION`. In the access-token strategy, the token row ID must match `tokenId` and the row must match both the user and configured `authentication.tokenType` (default `auth_token`); colliding user and token IDs do not substitute for ownership. The selected host guard authenticates the incoming request and checks token expiry.
- Tracking requires a live handle. A handle already carried by a browser sign-in is still checked after `sessionManagement` is disabled and is refused if its registry table is missing. For a tracked row, `requireLiveSession` enforces the earliest of a tracked browser session’s stored expiry, `last_seen_at + idleExpiry`, and any configured maximum age since sign-in (`absoluteExpiry`). A newly set or shortened `idleExpiry` or `absoluteExpiry` applies to existing registry rows immediately on the next check. Valid activity can refresh the idle deadline up to the absolute cap.
- The optional `sessionManagement.absoluteExpiry` accepts a positive duration string or seconds and must be at least `idleExpiry` (defaults to `'30d'`). Omission uses sliding idle expiry alone. See [session expiry configuration](../docs/guide/signed-in-devices.md#configuration).

## User flow

```mermaid
flowchart TD
 A["Host reads the authenticated guard identity"] --> B{"Does current credential and revision still validate?"}
 B -->|No| C["Return sign-in refusal and ask person to authenticate again"]
 B -->|Yes| D["Return safe current account fields including active state"]
```

## Code flow

Scope: the selected guard supplies trusted credential data. Account Kit checks current sign-in and policy in a transaction.

```mermaid
flowchart TD
 A["authentication.current calls requireCurrentAccountInTransaction"] --> B["requireCurrentAccountAndSession locks and loads account"]
 B --> S{"Configured strategy?"}
 S -->|Session| R["Check captured revision"]
 R -->|Tracking enabled or credential carries a handle| L["requireLiveSession matches user and handle and checks effectiveSessionExpiry (stored expiry, last_seen_at + idleExpiry, and optional absoluteExpiry)"]
 R -->|Tracking disabled and no handle| P["Evaluate canAccess under the same transaction"]
 S -->|Access tokens| T["Check tokenId names a row for this user and configured provider type"]
 L --> P
 T --> P
 B -->|Missing account| D["Throw E_ACCOUNT_KIT_INVALID_SESSION"]
 R -->|Missing or stale revision| D
 L -->|Missing registry, invalid or expired sign-in| D
 T -->|Invalid sign-in| D
 P -->|Denied| D
 P -->|Invalid decision| V["Throw E_ACCOUNT_KIT_INVALID_ACCESS_DECISION"]
 P -->|Allowed| Q["buildAccountProjection creates CurrentAccount"]
 Q -->|Tracked session| A1["touchSession refreshes the idle deadline at most every five minutes, capped by absolute expiry if configured"]
 Q -->|Other accepted credential| E["Commit and return CurrentAccount"]
 A1 --> E
```

**Code references:** [`current`](../src/authentication.ts), [`CurrentAccountInput`](../src/types_authentication.ts), [`TokenId`](../src/types_foundation.ts), [session checks](../src/session_tracking.ts), [effective expiry and cutoffs](../src/session_expiry.ts), [token owner scope](../src/access_token_owner.ts), [expiry configuration validation](../src/config_session_management.ts), [decision validation](../src/account_access_decision.ts), [account projection](../src/account_projection.ts), [`authentication tests`](../tests/authentication.spec.ts), [owner/type collision coverage](../tests/access_token_scope.spec.ts)
