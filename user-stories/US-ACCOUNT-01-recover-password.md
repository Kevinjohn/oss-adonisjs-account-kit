# US-ACCOUNT-01 — Request and complete password recovery

As an account holder, I want to request a password reset and use its one-time link so that I can regain access without revealing whether an address has an account.

**Status:** Current when `passwordReset` is enabled
**Access:** Anyone may request; only a valid reset-token holder may complete. Host owns HTTP response and delivery configuration.
**Entry:** Host calls `passwordReset.request`, optional `passwordReset.inspect`, and `passwordReset.reset`. The managed equivalents are POST `auth/password-reset`, POST `auth/password-reset/inspect` (`{ token }`), and POST `auth/password-reset/complete` (`{ token, password, passwordConfirmation }`).
**Documentation:** [getting-started.md](../docs/guide/getting-started.md)
**Source:** [`src/password_reset.ts`](../src/password_reset.ts)
**Coverage:** [`tests/password_reset_request.spec.ts`](../tests/password_reset_request.spec.ts), [`tests/password_reset_redeem.spec.ts`](../tests/password_reset_redeem.spec.ts)

## Acceptance criteria

- **Inputs and result:** `passwordReset.request({ email, clientKey })` returns `void`; `inspect({ token })` is read-only and returns a boolean; `reset({ token, password, contextWords? })` returns the updated account. When delivery and follow-up callbacks succeed, the request returns the same acknowledgement after the same minimum delay for known and unknown addresses. A known-address delivery or follow-up callback failure may surface as a service error after issuance commits.
- Completion accepts optional trusted `contextWords` and applies [new-password screening](US-ACCOUNT-70-configure-password-screening.md) using the current account email. A refused password or required breach lookup outage leaves an otherwise live link available for another attempt.
- Resetting an account whose sign-in address has never been confirmed confirms that address and applies live matching invitation grants when invitations are enabled, including when the account is active. For a confirmed address with a pending change, reset clears that pending change.
- Issuing a fresh reset link invalidates the older reset link for that account. A pre-commit issuance or reset failure rolls back that transaction. A fault after commit preserves the issued proof or changed password; the service still attempts the relevant follow-ups before surfacing the committed failure.
- Managed request validates `email`, supplies the request IP as `clientKey`, and returns 202 with the generic message, reporting any committed issuance failure separately. Managed inspection returns `{ valid: true }` or an invalid-proof response. Managed completion requires the [password and confirmation fields](REFERENCE.md#managed-password-fields) and returns `{ reset: true }`.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.
  The reset-request endpoint instead returns its generic 202 message.

## User flow

```mermaid
flowchart TD
  A["Submit email to request a reset link"] --> B{"Request accepted?"}
  B -->|No| R["Show request error"]
  B -->|Yes| C["See a generic acknowledgement; open the link if delivered"]
  C --> D["Optionally check that the link is usable"]
  D --> E["Submit link and new password"]
  E -->|Invalid link| F["Request another link"]
  E -->|Password refused| G["Choose another password and retry with the same usable link"]
  E -->|Required screening unavailable| S["Retry when screening is available"]
  E -->|Reset committed| H["Password changes and older credentials end"]
  H -->|Follow-up failure| I["Report failure; use the new password"]
```

## Code flow

```mermaid
flowchart TD
  A["Managed password-reset request validates email and supplies request IP; host may call directly"] --> B["passwordReset.request validates input, throttles client and email and looks up account"]
  B -->|Invalid input, throttle or other error| ERR["Wait for timing floor and propagate refusal"]
  B -->|Accepted| C{"Account exists with matching email after lock and re-read?"}
  C -->|No| D["Skip delivery; return after timing floor"]
  C -->|Yes| E["Upsert hashed token and run onPasswordResetIssuedTransaction; commit"]
  E -->|Pre-commit failure; issuance rolled back| ERR
  E -->|Committed result, including recovered fault| F["Run provision and follow-ups; wait for timing floor"]
  F -->|Committed failure| G["Service throws; managed handler reports failure and returns generic 202"]
  D -->|Managed| H["Generic 202"]
  F -->|Success| H2["Service resolves void; managed handler returns generic 202"]
  I["Managed POST inspect or host call"] --> J["passwordReset.inspect checks token expiry and current email without consuming; return boolean or managed proof response"]
  K["Managed POST validates password fields and policy; host may call directly"] --> L["passwordReset.reset checks capability, password rules and token shape; runs local and optional breach screening, then prepares password"]
  L -->|Refused| REJ["Return refusal without changing the password or spending a live link"]
  L --> M["Transaction finds the live proof and selects its account and invitation issuers for locking"]
  M -->|Invalid proof| REJ
  M --> LC["Lock the current account and relevant inviters, then recheck and consume the live proof"]
  LC -->|Invalid proof| REJ
  LC --> S["Screen the current account email before storing the password"]
  S -->|Refused; roll back token consumption| REJ
  S --> N["Store password; clear applicable social state and pending email correction; confirm a never-confirmed address and apply invitations, or clear a pending change on a confirmed address; clear verification proof and advance credentials"]
  N -->|Pre-commit failure; roll back| REJ
  N --> P["Commit; settleCommitted recovers the committed result even if the transaction reports a fault"]
  P --> O["Attempt observers, notices and invitation follow-ups; return account or managed reset acknowledgement, or surface committed failure to service callers and acknowledge it in managed HTTP"]
```

**Code references:** [implementation](../src/password_reset.ts), [`tests/password_reset_request.spec.ts`](../tests/password_reset_request.spec.ts), [`tests/password_reset_redeem.spec.ts`](../tests/password_reset_redeem.spec.ts), [request implementation](../src/password_reset_request.ts), [managed password reset](../src/http/handlers_password_reset.ts), [managed committed-failure response](../src/http/managed.ts)
