# US-ACCOUNT-04 — Sign out the current credential

As a signed-in account holder, I want to sign out of the current session or token so that I can end access through the credential used for this request.

**Status:** Current
**Access:** Host authenticates the current request and passes its credential/guard context.
**Entry:** Host calls `authentication.revokeCredential` or mounts `account.credential.revoke` (POST `account/logout`). An application using `accountKitSessionGuard` can obtain the request adapter with `ctx.auth.use(name).forRequest()`.
**Documentation:** [authentication.md](../docs/guide/authentication.md)
**Source:** [`src/authentication.ts`](../src/authentication.ts)
**Coverage:** [`tests/authentication.spec.ts`](../tests/authentication.spec.ts)

## Acceptance criteria

- **Inputs and result:** `authentication.revokeCredential(guard, credential?, current?)` returns `void`. The host authenticates the request and supplies its guard; managed access-token routes require `credentialForRevocation(context)` to select the current token; a supplied session handle selects the account-owned registry row even if session management has since been disabled. A named or strategy-bearing guard must match the configured guard when `current` is supplied.
- Managed session logout terminates a stale session and returns 204 when current-account resolution raises `E_ACCOUNT_KIT_INVALID_SESSION` and either current input was obtained or the session still carries sign-in state. An anonymous request without that state is refused. When the [opt-in stale browser middleware](US-ACCOUNT-72-clear-stale-browser-session.md) has already cleared the sign-in, the managed route sees the signed-out request.

## User flow

```mermaid
flowchart TD
 A["Signed-in person submits sign-out"] --> B{"Does host guard accept current credential?"}
 B -->|No and no retained session state| C["Sign-out request fails authentication"]
 B -->|Yes| D["Terminate current session or token"]
 B -->|Managed session is stale but retains sign-in state| D
 D --> E["Later use of that credential is denied"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed account.credential.revoke resolves current guard and account"] -->|Current account accepted| N["Resolve request guard; credentialForRevocation is required for tokens and optional for sessions"]
  M -->|Invalid session with current input or retained session state| S["Terminate browser session and return 204"]
  M -->|Invalid session without retained state, or another error| X["Propagate refusal"]
  N --> A["authentication.revokeCredential"]
  H["Host supplies guard and available credential/current evidence"] --> A
  A --> B["Require authentication and, when supplied with current context, validate guard name or strategy"]
  B -->|Configuration refused| X
  B -->|No current handle| D["Call guard.terminate with credential"]
  B -->|Current handle| C["Lock account and delete its matching registry row if the table exists"]
  C -->|Committed, including post-commit fault| D
  C -->|Pre-commit failure| F["Propagate error before guard termination"]
  D -->|Success without a prior post-commit fault| E["Service resolves void; managed handler returns 204"]
  D -->|Prior post-commit fault| P["Surface committed failure even if termination succeeded"]
  D -->|Failure after registry commit| G["Surface committed failure; deleted registry row stays deleted"]
  D -->|Failure without registry transaction| V["Propagate termination error"]
```

**Code references:** [implementation](../src/authentication.ts), [`tests/authentication.spec.ts`](../tests/authentication.spec.ts), [managed request and stale-session branch](../src/http/managed_execution.ts), [session state checks](../src/http/managed_session_guard.ts), [managed logout](../src/http/handlers_authentication.ts), [session guard adapter](../src/auth/session_guard.ts)
