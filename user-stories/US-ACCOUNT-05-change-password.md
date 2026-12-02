# US-ACCOUNT-05 — Change the current password

As a signed-in account holder, I want to replace my password so that I can protect the account and invalidate older sign-ins.

**Status:** Current when `emailPasswordManagement` is enabled
**Access:** `actorId` identifies the signed-in user. A password account must prove `currentPassword`; a social-only account may provide a purpose-bound `recentProof`. The host decides which caller may invoke the service.
**Entry:** Host calls `emailPasswordManagement.changePassword` or mounts `account.password.change` (POST `account/password`). See the [managed password fields](REFERENCE.md#managed-password-fields).
**Documentation:** [Account operations](../docs/guide/account-operations.md)
**Source:** [`src/change_password.ts`](../src/change_password.ts)
**Coverage:** [`tests/credentials_password_change.spec.ts`](../tests/credentials_password_change.spec.ts)

## Acceptance criteria

- Service input requires `actorId` and `newPassword`; `currentPassword` is required for a password account, while a social-only account uses `recentProof`. `keepCurrent` is optional and identifies the caller's own session handle or token ID to preserve. The new password must be 8–256 Unicode code points and satisfy configured password policy.
- Direct callers may supply trusted `contextWords` in addition to the configured [new-password screening](US-ACCOUNT-70-configure-password-screening.md). The email check uses the actor's locked account record. An invalid proof, unknown actor, password refusal or required breach lookup outage leaves the existing password unchanged. An email-screening refusal rolls back consumption of a valid social proof.
- An accepted change stores the new password, clears applicable recovery proofs, advances credential state, ends other credentials according to `keepCurrent`, and runs observers/notification callbacks after commit. For a preserved session, the caller must refresh the stored revision. The service returns the resulting revision; post-commit failure does not undo the change.
- The social proof is bound to `password_change` and requires `socialAuthentication`. Managed password changes use an active account check by default, forward current credential evidence as `keepCurrent`, and return 200 with `{ changed: true }`. The managed session handler calls the guard's optional `refresh` on success or on a recognised committed follow-up error. If refresh fails after an otherwise successful change, the password remains changed and a committed error propagates. If a committed failure was already being reported, the handler logs the refresh failure and preserves the original error.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
    A["Account holder submits current proof and new password"] --> B{"Proof valid and new password meets length and screening rules?"}
    B -->|Proof or password refused| C["Show refusal; existing password stays active"]
    B -->|Required screening unavailable| S["Retry when screening is available"]
    C --> A
    B -->|Yes| D["Password changes and other sign-ins end"]
    D --> E["Keep the caller sign-in only when its handle or token ID matches keepCurrent"]
    E --> F["Show completed change after callbacks succeed, or report a follow-up failure while retaining the committed change"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed handler resolves current account, validates new-password code-point bounds and forwards current session handle or token ID"] --> A["emailPasswordManagement.changePassword"]
  H0["Host calls with authorised actor ID and optional keepCurrent"] --> A
  A --> B["Check capability, code-point password rules and local screening; consume identity:user throttle before optional breach lookup"]
  B -->|Refused| X["Return refusal without changing password"]
  B -->|Accepted| P["Prepare password"]
  P --> C["Transaction: confirmActor locks and verifies actor or consumes purpose-bound social proof"]
  C -->|Refused| X
  C -->|Accepted| S["Screen the actor email"]
  S -->|Refused; roll back any proof consumption| X
  S -->|Accepted| F["Store password, clear pending email change and applicable recovery proofs, and run invalidateChangedCredentials with keepCurrent"]
  F --> G["Read resulting revision within transaction; commit"]
  G --> H["Run credential observer, password notice and lifecycle callback"]
  H -->|Success| J["Return revision; managed session invokes optional guard refresh, then returns changed true"]
  H -->|Failure| K["Attach committed revision to error; managed session invokes optional refresh before propagating"]
  J -->|Refresh fails| R["Propagate refresh error; password remains changed"]
  K -->|Refresh fails| L["Log refresh failure and propagate the original committed error"]
```

**Code references:** [`changePassword`](../src/change_password.ts), [`confirmActor`](../src/actor_confirmation.ts), [`invalidateChangedCredentials`](../src/credential_revision.ts), [`managed password handler`](../src/http/handlers_email_password_management.ts), [`password change tests`](../tests/credentials_password_change.spec.ts), [managed committed-failure response](../src/http/managed.ts)
