# US-ACCOUNT-74 — Recover a committed follow-up failure

As an application operator, I want to identify the saved outcome of an account operation whose notification or observer failed so that people can recover without repeating the original write.

**Status:** Operator
**Access:** The host owns diagnostics, recovery authorisation and any durable delivery mechanism.
**Entry:** An operation returns `E_ACCOUNT_KIT_DELIVERY` or `E_ACCOUNT_KIT_POST_COMMIT`, or its client sees the documented partial-success response.
**Documentation:** [Recover from committed notification or observer failures](../docs/guide/operations.md#recover-from-committed-notification-or-observer-failures)
**Source:** [Follow-up effects](../src/effects.ts), [public error mapping](../src/error_response.ts), [managed dispatch](../src/http/managed.ts)
**Coverage:** [Lifecycle effects](../tests/lifecycle_effects.spec.ts), [managed write responses](../tests/managed_http_write_responses.spec.ts)

## Acceptance criteria

- A delivery-only failure produces `E_ACCOUNT_KIT_DELIVERY`. An observer or commit-listener failure produces `E_ACCOUNT_KIT_POST_COMMIT`, including when delivery also fails. Either maps with `committed: true`. Managed writes that support partial success return 202 with `{ committed: true }`; a host-owned route chooses its normal or partial-success response and records a redacted diagnostic.
- Verify the saved result using the host's authorised reads. For signup, use sign-in and resend verification or generic password recovery. For a pending invitation, find it and resend it. For an accepted invitation, use sign-in or password recovery. A reset-link delivery failure still allows another generic reset request.
- The API example outbox stores retryable password-reset-completion and password-change notices. Reset-link provisions, signup and invitation delivery rely on their own recovery paths. Any additional durable retry belongs to the host.

## User flow

```mermaid
flowchart TD
  A["Operator receives a committed follow-up failure report"] --> B["Check the saved outcome through authorised tools"]
  B --> C{"What needs recovery?"}
  C -->|Signup or invitation accepted| D["Guide the person through sign-in, verification resend or generic password recovery"]
  C -->|Pending invitation| E["Find and resend the same invitation"]
  C -->|Missing reset link| F["Request a fresh reset link through the generic route"]
  C -->|Stored notice| G["Use the host's notice retry workflow"]
```

## Code flow

```mermaid
flowchart TD
  A["Operation confirms commit, including a committed fault surfaced through settleCommitted"] --> B["finishCommitted runs follow-ups; postCommit attempts independent delivery and observers"]
  B --> C{"Which follow-up or commit listener failed?"}
  C -->|None| D["Return ordinary result"]
  C -->|Delivery only| E["Throw E_ACCOUNT_KIT_DELIVERY"]
  C -->|Observer or commit listener| F["Throw E_ACCOUNT_KIT_POST_COMMIT"]
  E --> G
  F --> G{"Response boundary"}
  G -->|Managed write with committed response| H["ManagedRoutes returns 202 and committed true"]
  G -->|Application-owned| I["Host maps committed failure and selects its recovery path"]
```

**Code references:** [effects and error precedence](../src/effects.ts), [committed error classification](../src/errors.ts), [public errors](../src/error_response.ts), [managed response](../src/http/managed.ts), [API example outbox](../examples/api/app/services/account_kit_outbox.ts)
