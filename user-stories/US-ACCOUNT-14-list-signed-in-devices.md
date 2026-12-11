# US-ACCOUNT-14 — Review signed-in devices

As a signed-in account holder, I want to see the account’s recorded sign-ins so that I can identify sessions that should be revoked.

**Status:** Current when `sessionManagement` is enabled and `authentication` is configured
**Access:** Authenticated current account; feature requires configured authentication and session management.
**Entry:** Host calls `authentication.sessions.list({ current })` or mounts `account.sessions.list` (GET `account/sessions`, limited access).
**Documentation:** [signed-in-devices.md](../docs/guide/signed-in-devices.md)
**Source:** [`src/session_management.ts`](../src/session_management.ts), [`src/session_expiry.ts`](../src/session_expiry.ts)
**Coverage:** [`tests/session_management.spec.ts`](../tests/session_management.spec.ts)

## Acceptance criteria

- **Inputs and result:** `authentication.sessions.list({ current })` returns the caller’s live sign-ins ordered by descending sign-in ID, each with `id`, label, timestamps and a `current` marker. `current` includes `userId` and strategy-specific evidence: credential `revision` plus `sessionHandle` for a registry-backed session, or `tokenId` for an access token.
- For tracked browser sessions, `expiresAt` shows the effective deadline (`effectiveSessionExpiry`): the earliest of the stored expiry, `last_seen_at + idleExpiry`, and any configured [absolute deadline](../docs/guide/signed-in-devices.md#configuration) measured from sign-in. The list filters rows using `sessionExpiryCutoff` and omits rows whose effective deadline has passed, including rows created before `idleExpiry` or `absoluteExpiry` was set or shortened. Access tokens use their stored expiry and the configured provider type.
- Managed success returns 200 with `{ sessions }`. The session path may update the current sign-in’s last-seen timestamp during the credential check.

## User flow

```mermaid
flowchart TD
 A["Signed-in account holder opens device list"] --> B{"Does the current session or token validate?"}
 B -->|No| C["Return authentication refusal"]
 B -->|Yes| D["Show only this account's live sessions/tokens with current marker"]
```

## Code flow

```mermaid
flowchart TD
  M["executeManagedRequest resolves current credential; reuses accepted native guard evidence or calls authentication.current"] -->|Accepted| MH["account.sessions.list handler"]
  M -->|Refused| MX["Managed error mapper reports authentication refusal"]
  MH --> A["authentication.sessions.list"]
  H["Host supplies current credential evidence"] --> A
  A --> B["requireSessionManagement checks capability and authentication"]
  B --> C["withCurrentSession checks current credential and resolves sign-in storage"]
  C -->|Refused| X["Propagate current-credential refusal"]
  C -->|Tracked session| D["Read account_sessions rows filtered by stored expiry and sessionExpiryCutoff (last_seen_at + idleExpiry and optional created_at + absoluteExpiry), then compute effectiveSessionExpiry"]
  C -->|Access tokens| T["Read matching user and provider type in token table; use stored expiry"]
  D --> E["Exclude expired rows and return SignIn list ordered by descending ID with current marker"]
  T --> E
  E -->|Managed| G["Return 200 with sessions"]
```

**Code references:** [implementation](../src/session_management.ts), [expiry cutoffs and effective deadline](../src/session_expiry.ts), [`tests/session_management.spec.ts`](../tests/session_management.spec.ts), [managed request checks](../src/http/managed_execution.ts), [managed sessions](../src/http/handlers_session_management.ts), [current credential check](../src/authentication.ts), [tracked session checks](../src/session_tracking.ts), [token owner scope](../src/access_token_owner.ts), [provider isolation tests](../tests/access_token_scope.spec.ts)
