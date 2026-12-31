# US-ACCOUNT-09 — Accept an invitation

As an invited person, I want to redeem the invitation sent to my address so that I can join through the host-approved invitation path.

**Status:** Current when the host explicitly enables the opt-in `invitations` capability
**Access:** Enabled invitation capability and a valid token issued for the recipient email; host callbacks own membership grants.
**Entry:** Host calls `invitations.accept` or mounts POST `auth/invitations/inspect` (`{ token }`) and POST `auth/invitations/accept`. The managed acceptance handler reads `token` strictly from `request.body()` and its default validator uses the [password fields](REFERENCE.md#managed-password-fields) and optional `registrationData`. A host replacement can supply its own HTTP schema for the remaining acceptance fields.
**Documentation:** [usage.md](../docs/guide/usage.md)
**Source:** [`src/invitations.ts`](../src/invitations.ts)
**Coverage:** [`tests/invitations_acceptance.spec.ts`](../tests/invitations_acceptance.spec.ts)

## Acceptance criteria

- **Inputs and result:** `invitations.inspect({ token })` returns `{ email, role, scope }` for the presented live invitation or `null`, without consuming it (do not store secrets in `scope`, and note that acceptance may consume other live invitations for the same email across scopes). `invitations.accept({ token, password, contextWords?, registrationData? })` returns the created account, checks password and mapped registration fields, and consumes the selected invitation plus all other live invitations for that email across scopes in one transaction. It runs each `onInvitationAccepted` callback in ascending scope order and does not invoke an inviter authorisation callback.
- Direct acceptance accepts optional trusted `contextWords`. [New-password screening](US-ACCOUNT-70-configure-password-screening.md) uses the live invitation's email before account creation or token consumption. A refused password or required breach lookup outage leaves an otherwise live invitation available for another attempt.
- The managed preview returns the email, role and nullable scope or an invalid-proof response. Managed acceptance returns 201 with the represented account. A failed transaction rolls back the account and invitation consumption together. A post-commit follow-up failure leaves acceptance complete.
- After a duplicate-address failure, the service rechecks the invitation after rollback. If another acceptance has consumed it, the result is invalid token; if it remains live, the registered-address refusal remains.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
 A["Open invitation and optionally preview email, role and scope"] --> B{"Does the link pass the preview?"}
 B -->|No| C["Show unavailable invitation; ask for a fresh link"]
 B -->|Yes or preview skipped| D["Submit token, password and allowed fields"]
 D --> E{"Is invitation live and password/fields valid?"}
 E -->|Unusable link| C
 E -->|Refused password or fields| F["Correct the submission and retry with the same usable link"]
 E -->|Required screening unavailable| S["Retry when screening is available"]
 E -->|Yes| G["Create account; consume selected and other live invitations across scopes"]
 G --> H["Apply each host grant in scope order in the same transaction"]
 H --> I["Account exists even if a post-commit follow-up fails"]
```

## Code flow

```mermaid
flowchart TD
  P0["Managed invitation POST inspect or direct invitations.inspect"] --> P1["Return email, role and scope from live token without consuming; invalid proof returns null or managed refusal"]
  M["Managed acceptance validates password and configurable fields"] --> A["invitations.accept"]
  H0["Host submits token, password and optional registration data"] --> A
  A --> B["Check capability, password rules and token shape; run local and optional breach screening"]
  B -->|Refused| E["Return refusal without creating an account or spending a live invitation"]
  B --> P["Map registration fields and prepare password"]
  P --> T["Transaction reads live invitation and screens its recipient email"]
  T -->|Invalid proof or email screening refusal| E
  T --> C["Check whether the recipient address is already registered"]
  C -->|Duplicate address| Q["Roll back and inspect invitation again; report invalid token if consumed, otherwise registered address"]
  C -->|Eligible| L["Lock the pending inviters before claiming the unique user email"]
  L --> F["Create account, then consume selected token and recheck address"]
  F -->|Proof changed; roll back| E
  F -->|Accepted| G["Consume other live invitations; verify email and invoke host acceptance callbacks in ascending scope order"]
  G --> H["Commit; emit acceptance follow-ups and return saved account or managed 201; surface committed failure if one occurs"]
  F -->|Concurrent duplicate email| Q
```

**Code references:** [implementation](../src/invitations.ts), [`tests/invitations_acceptance.spec.ts`](../tests/invitations_acceptance.spec.ts), [managed invitation preview and acceptance](../src/http/handlers_invitations.ts), [invitation grant order](../src/invitation_match.ts), [managed committed-failure response](../src/http/managed.ts)
