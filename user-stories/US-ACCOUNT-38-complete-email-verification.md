# US-ACCOUNT-38 — Confirm an email address

As an account holder with an activation link, I want to confirm my email address so that my account becomes active.

**Status:** Current when `emailVerification` is enabled
**Access:** Managed proof inspection and completion use public routes. Completion requires a valid single-use activation token. In `'set-password'` mode (default), a password accepted by configured policy is also required; in `'confirm-only'` mode, the account must already have a password and completion accepts no password input.
**Entry:** Host calls `emailVerification.inspect` or `emailVerification.complete`. Managed POST `auth/email-verification/inspect` (`{ token }`) and POST `auth/email-verification/complete` are public proof routes. Completion requires `{ token }` plus the [managed password fields](REFERENCE.md#managed-password-fields) in `'set-password'` mode, and requires only `{ token }` (rejecting `password` with 422) in `'confirm-only'` mode.
**Documentation:** [Registration](../docs/guide/registration.md)
**Source:** [`src/verification.ts`](../src/verification.ts)
**Coverage:** [`tests/verification.spec.ts`](../tests/verification.spec.ts)

## Acceptance criteria

- Inspection takes `token` and returns a boolean without spending it. Completion takes `{ token, password?, contextWords? }` and returns `verified`. Direct callers may provide trusted terms through `contextWords` in `'set-password'` mode.
- In `'set-password'` mode (default), completion applies [new-password screening](US-ACCOUNT-70-configure-password-screening.md) using the current account email. A refused password or required breach lookup outage leaves an otherwise live activation link available for another attempt. A valid token is consumed once, confirms the address, sets the password, invalidates prior credentials within the [configured authentication scope](REFERENCE.md#access-token-provider-scope), clears applicable recovery proofs and applies all live matching invitation grants when invitations are enabled.
- In `'confirm-only'` mode, supplying `password` fails closed with `E_ACCOUNT_KIT_INVALID_INPUT` (HTTP 422 on managed routes) without consuming the token. A valid token is consumed once, confirms the address, clears applicable recovery proofs and pending social state, and applies all live matching invitation grants without changing the password, advancing `credentials_changed_at`, revoking sessions/tokens, or invoking credential-change hooks. Existing limited sessions can pass `authentication.requireActive` on their next request if credentials and host access still pass. If the account has no password, completion throws `E_ACCOUNT_KIT_INVALID_INPUT` and rolls back token consumption. The account needs a password or eligible provider confirmation to complete activation.
- An invalid, expired or already-used token does not activate the account in either mode. An account holder with a limited sign-in can use [managed resend](US-ACCOUNT-37-resend-verification.md). A passwordless email-first registrant without a sign-in uses [password recovery](US-ACCOUNT-01-recover-password.md) when enabled or the host’s recovery flow.
- Credential observers (in `'set-password'` mode) and lifecycle callbacks run after commit. If a follow-up fails, activation and proof consumption remain committed; the user must not retry the consumed link as though activation rolled back.
- Managed requests set proof safety headers, check the configured guard and spend the proof route’s IP budget before the proof handler. The session-strategy POST also requires Shield middleware. Managed inspection returns 200 with `{ valid: true }` or an invalid-proof response. Managed completion returns 200 with `{ verified: true }` on success.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
  A["Open activation link and optionally check it"] --> B{"Link usable?"}
  B -->|No| C{"Can the account holder authenticate for resend?"}
  C -->|Yes| RS["Request another verification link"]
  C -->|No| RC["Use enabled password recovery or the host recovery flow"]
  B -->|Yes, set-password mode| D["Submit token and new password"]
  B -->|Yes, confirm-only mode| D2["Submit token without a password"]
  D -->|Password refused| F["Choose another password and retry with the same usable link"]
  D -->|Required screening unavailable| S["Retry when screening is available"]
  D -->|Expired, used or stale link| C
  D -->|Committed| G["Address confirmed, password set and prior credentials invalidated"]
  D2 -->|Invalid link| C
  D2 -->|Account has no password| Y["Use the host recovery path or eligible provider confirmation"]
  D2 -->|Password supplied| Y2["Resubmit without a password"]
  D2 -->|Committed| G2["Address confirmed; existing password and sessions preserved"]
  G -->|Success| I["See verification complete"]
  G2 -->|Success| I
  G -->|Follow-up failure| J["Activation remains committed; use the new password"]
  G2 -->|Follow-up failure| J2["Activation remains committed; continue with existing session"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed POST inspect or complete enters executeManagedRequest"] --> MH["Apply proof headers; check Shield prerequisite for session POST, assert guard and spend proof IP budget"]
  MH -->|Refused| MX["Return managed refusal before proof handler"]
  MH -->|POST inspect| A
  MI0["Host calls emailVerification.inspect"] --> A["emailVerification.inspect checks capability and reads live matching activation proof without consuming"]
  A --> Q["Return boolean or managed proof response"]
  MH -->|POST complete| N["Managed POST chooses input handling by completionMode"]
  N -->|set-password| MV["Validate token and matching password fields from request.body(); check password rules"]
  MV -->|Refused| P
  MV -->|Accepted| CAP
  N -->|confirm-only| MI["Validate body token; forward body password when present"]
  MI --> CAP["emailVerification.complete checks capability"]
  DH["Host calls emailVerification.complete directly"] --> CAP
  CAP --> CM{"completionMode"}
  CM -->|confirm-only| CO1["Reject if password supplied; check token shape"]
  CO1 -->|Refused| P["Return refusal without activating account or spending a live link"]
  CO1 -->|Valid| CO2["Transaction: consumeActivation locks the account and relevant inviters, then rechecks and consumes the live proof"]
  CO2 -->|Proof invalid or fault| R["Roll back and surface error"]
  CO2 -->|Proof accepted| CO4{"Does account already have a password?"}
  CO4 -->|No| CO5["Roll back consumption; throw E_ACCOUNT_KIT_PROVIDER_CONFIRMATION_REQUIRED with the invalid-input code"]
  CO4 -->|Yes| CO6["activateClaim confirms address, matches live invitation grants and clears recovery proofs and pending social state; commit"]
  CO6 -->|Pre-commit fault| R
  CO6 -->|Committed| CO3["Run lifecycle and invitation follow-ups"]
  CO3 -->|Success| K["Return verified or managed verified acknowledgement"]
  CO3 -->|Failure| L{"Who called completion?"}
  L -->|Direct service| DR["Throw committed failure; activation and token consumption stand"]
  L -->|Managed HTTP recognises committed fault| ACK["Return 202 with committed true"]
  CM -->|set-password| E["Check password rules and token shape; run local and optional breach screening, then prepare password"]
  E -->|Refused| P
  E --> F["Transaction finds the activation proof; consumeActivation locks the account and relevant inviters, then rechecks and consumes the proof"]
  F -->|Proof invalid or no longer valid| R
  F -->|Accepted| T["Screen the current account email"]
  T -->|Refused| RB["Roll back proof consumption and surface password refusal"]
  T -->|Accepted| G["Store password; activateClaim confirms email, invokes host callbacks for live invitations, and clears password reset proofs and pending social state as configured"]
  G --> H["invalidateChangedCredentials invalidates prior credentials; commit"]
  H --> I["Run credential observer, lifecycle and invitation follow-ups"]
  I -->|Success| K
  I -->|Failure| L
```

**Code references:** [`inspectVerification` and `completeVerification`](../src/verification.ts), [`verification tests`](../tests/verification.spec.ts), [managed verification](../src/http/handlers_email_verification.ts), [public route selection](../src/http/routes.ts), [shared proof prerequisites](../src/http/managed_execution.ts), [activation transaction](../src/activation_claim.ts), [token consumption](../src/token_consumption.ts), [single-use row deletion](../src/consume_rows.ts), [managed committed-failure response](../src/http/managed.ts)
