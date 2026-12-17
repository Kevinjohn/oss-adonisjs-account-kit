# US-ACCOUNT-13 — Sign in with an email link

As an existing account holder, I want to request and complete an opt-in passwordless sign-in link so that I can sign in without entering a password.

**Status:** Current when `magicLinkLogin` is enabled
**Access:** Issuance requires configured authentication and an existing active account allowed by the sign-in decision. Request uses generic acknowledgement and rate limits; completion must be bound to the requesting browser/app challenge.
**Entry:** Host calls `magicLink.request`, optional `magicLink.inspect`, then `magicLink.complete(input, guard)`, or mounts POST `auth/magic-link`, POST `auth/magic-link/inspect` (`{ token }`), and POST `auth/magic-link/complete` (`{ token, verifier? }`).
**Documentation:** [magic-link.md](../docs/guide/magic-link.md)
**Source:** [`src/magic_link.ts`](../src/magic_link.ts)
**Coverage:** [`tests/magic_link.spec.ts`](../tests/magic_link.spec.ts), [`tests/magic_link_completion.spec.ts`](../tests/magic_link_completion.spec.ts)

## Acceptance criteria

- **Inputs and result:** `magicLink.request({ email, clientKey, clientChallenge })` resolves `void` whether it issues a link or silently skips an unknown or ineligible address. Issuance requires an existing active account allowed by sign-in policy. The challenge is a 43-character base64url SHA-256 digest of a verifier kept by the initiating client. Optional `inspect({ token })` checks matching current email and active status without consuming the link. `complete({ token, verifier }, guard)` returns account and credential. A well-shaped completion with the wrong verifier consumes the link. An inactive account or denied `canAccess` check also consumes it. The owner must request a fresh link. A mismatched guard name or strategy is a configuration error. A missing managed verifier, malformed proof or address mismatch is refused without consuming the link.
- Issuing a fresh magic link invalidates the older link for that account.
- Managed session routes require persistent AdonisJS session middleware. The browser keeps its session and the server derives the challenge and holds the verifier. Managed access-token clients send their own `clientChallenge` and `verifier`. Managed request returns the generic 202 and reports committed follow-up errors separately. Managed completion returns 200 with the represented account and a bearer token only in the access-token strategy.
- Completion joins the [shared credential issuance path](US-ACCOUNT-03-sign-in.md#code-flow) after consuming the link. The [configured token defaults](../docs/guide/authentication.md#token-guard-requirements) apply to the bearer token issued at that point.

## User flow

```mermaid
flowchart TD
 A["Request a sign-in link with an email"] --> Q{"How is the verifier held?"}
 Q -->|Managed session| S0["Server creates or reuses the browser session verifier"]
 Q -->|Client or host| S1["Client or host retains a verifier and supplies its challenge"]
 S0 --> B["Receive generic managed acknowledgement"]
 S1 -->|Managed bearer route| B
 S1 -->|Direct service| B0["Host receives no delivery result and owns the user response"]
 B --> C["If a link is delivered, open it in the same browser or app"]
 B0 --> C
 C -->|Optional preview| D{"Does inspection find a live link?"}
 C -->|Submit without preview| F
 D -->|No| E["Request another link"]
 D -->|Yes| F{"Is a valid verifier supplied and does the proof match the account address?"}
 F -->|No| G["Refuse malformed proof or stale address without consuming the link"]
 F -->|Yes| H{"Does verifier match, and is the account active and allowed?"}
 H -->|No| I["Consume link and refuse; owner requests a fresh link"]
 H -->|Yes| J["Consume once and try to establish sign-in"]
 J -->|Failure| E
 J -->|Browser session| OK["Continue signed in with the browser session"]
 J -->|Access token| OKT["Receive a bearer token"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed request validates email; session handler derives challenge from stored or new verifier; token client supplies challenge"] --> A["magicLink.request"]
  H0["Host supplies email, client key and client challenge"] --> A
  A --> B["Check capability, authentication and inputs; consume client/email budgets and look up account"]
  B --> C{"Existing account still matches email, active and allowed under lock?"}
  C -->|No| K["Skip issuance"]
  C -->|Yes| T["Upsert hashed proof; commit and run delivery and lifecycle follow-ups"]
  K --> Z["Wait for timing floor"]
  T --> Z
  Z -->|Service| O["Resolve void or propagate failure"]
  Z -->|Managed success or reported committed failure| Q0{"Guard strategy?"}
  Q0 -->|Session| N["Acknowledge verifier binding even if issuance was skipped. Return generic 202."]
  Q0 -->|Access token| N2["Return generic 202"]
  I["Managed POST inspect or direct magicLink.inspect"] --> J["Check live token, email and active state without consuming; return boolean or managed proof response"]
  H1["Host supplies token, verifier and configured guard"] --> R
  W["Managed POST validates body and reads verifier from session or bearer client"] -->|Verifier available| R["magicLink.complete calls requireConfiguredGuard, then checks proof shape"]
  W -->|Invalid payload or missing verifier| X["Refuse before consumption"]
  R -->|Guard mismatch or malformed proof| X
  R -->|Well-formed proof| S["Transaction attempts consumption and checks matching account email"]
  S -->|Invalid token or changed email| Y["Throw and roll back"]
  S -->|Matching account| V["Check verifier, active state and canAccess"]
  V -->|Refused| U["Commit consumption and throw invalid token"]
  V -->|Invalid decision or unexpected error| Y
  V -->|Accepted| C2["Commit consumption, then establishCredential and recheck account before returning"]
  C2 -->|Issuance fails| CF["Refuse; committed link remains consumed"]
  C2 -->|Success| CF2["Return account and credential; managed handler returns strategy-specific 200; the shared browser binding remains available"]
```

**Code references:** [implementation](../src/magic_link.ts), [`tests/magic_link.spec.ts`](../tests/magic_link.spec.ts), [`tests/magic_link_completion.spec.ts`](../tests/magic_link_completion.spec.ts), [managed magic link](../src/http/handlers_magic_link.ts), [session binding](../src/http/magic_link_session.ts), [credential issuance](../src/credential_issuance.ts), [guard validation](../src/authentication_config.ts)
