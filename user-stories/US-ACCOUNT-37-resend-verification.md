# US-ACCOUNT-37 — Resend email verification

As an account holder with an unconfirmed address, I want to request another verification link so that I can activate my account.

**Status:** Current when `emailVerification` is enabled
**Access:** The host supplies a userId from its authorised request context; Account Kit rate-limits per user.
**Entry:** Host calls `emailVerification.send({ userId })` or mounts `account.emailVerification.send` (POST `account/email-verification/send`, limited access).
**Documentation:** [Registration](../docs/guide/registration.md)
**Source:** [`src/verification.ts`](../src/verification.ts)
**Coverage:** [`tests/verification.spec.ts`](../tests/verification.spec.ts)

## Acceptance criteria

- Required input is the account `userId`; an unknown id throws `E_ACCOUNT_KIT_INVALID_INPUT`. The result is `sent` or `already_verified`. A repeated request during the one-minute cooldown reuses the active link and does not send another message.
- A confirmed sign-in address returns `already_verified` before spending the per-user throttle budget, including when a different address change is pending. An unconfirmed sign-in address with a different pending change raises `E_ACCOUNT_KIT_UNVERIFIED_EMAIL` because the change occupies the proof row. An inactive account awaiting claim or an active account with an unconfirmed address and no pending change can receive an activation provision after issuance commits.
- The managed handler derives `userId` from the authenticated account and returns 200 with `{ result }`. When delivery fails after issuance commits, the service attempts to reopen the cooldown so another request can deliver a fresh link.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
 A["Account holder asks host to resend verification"] --> B{"Can an activation link be issued?"}
 B -->|Address already confirmed| C["Show already verified outcome"]
 B -->|Unconfirmed address with another change pending| H["Refuse while the pending change occupies the proof"]
 B -->|Activation eligible| D{"Is resend inside one-minute cooldown?"}
 D -->|Yes| E["Acknowledge without another delivery"]
 D -->|No| F["Issue current activation link and deliver it"]
 F -->|Delivery failure| G["Request another link when eligible"]
```

## Code flow

```mermaid
flowchart TD
 M["Managed route resolves actor; host may supply authorised ID directly"] --> A["emailVerification.send checks emailVerification capability"]
 A --> B{"Account found?"}
 B -->|No| X["Throw E_ACCOUNT_KIT_INVALID_INPUT"]
 B -->|Yes| C{"activationProofForSend result?"}
 C -->|Confirmed address| D["Return already_verified before any throttle"]
 C -->|Unconfirmed address with a different pending change| U["Throw E_ACCOUNT_KIT_UNVERIFIED_EMAIL before throttling"]
 C -->|Activation proof needed| T["Consume verification:user throttle budget"]
 T --> R{"Recent activation issue?"}
 R -->|Yes| E["Return sent; reuse link state and send no message"]
 R -->|No| F["Transaction locks account and reloads it"]
 F --> F1{"Reloaded account and activation proof state?"}
 F1 -->|Missing or confirmed| D2["Commit without storing; return already_verified if no committed fault"]
 F1 -->|Activation proof needed| F2{"Recent activation issued meanwhile?"}
 F1 -->|Unconfirmed with different pending change| U2["Roll back and throw E_ACCOUNT_KIT_UNVERIFIED_EMAIL"]
 F2 -->|Yes| E2["Commit without storing or sending; return sent if no committed fault"]
 F2 -->|No| F3["Store hashed activation token"]
 F3 --> G["Commit and send accountActivationProvision; return sent or surface delivery failure after attempting to reopen cooldown"]
 D2 -->|Commit listener fails| X2["Propagate committed fault without sending"]
 E2 -->|Commit listener fails| X2
```

**Code references:** [`sendVerification`](../src/verification.ts), [account address states](../src/account_projection.ts), [activation proof selection](../src/email_verification_proof.ts), [`verification tests`](../tests/verification.spec.ts), [managed verification send](../src/http/handlers_email_verification.ts), [resend cooldown](../src/token_reuse.ts), [managed committed-failure response](../src/http/managed.ts)
