# US-ACCOUNT-12 — Revoke an invitation

As an authorised inviter, I want to cancel an outstanding invitation so that I can prevent its token from granting membership.

**Status:** Current when the host explicitly enables the opt-in `invitations` capability
**Access:** Host authorisation callback must permit managing this invitation. An optional exact `scope` precondition is checked before invitation-management authorisation.
**Entry:** Host calls `invitations.revoke({ actorId, invitationId, scope? })` or mounts `account.invitation.revoke` (DELETE `account/invitations/:id`, active access by default).
**Documentation:** [usage.md](../docs/guide/usage.md)
**Source:** [`src/invitation_management.ts`](../src/invitation_management.ts)
**Coverage:** [`tests/invitations_revoke.spec.ts`](../tests/invitations_revoke.spec.ts)

## Acceptance criteria

- **Inputs and result:** `invitations.revoke({ actorId, invitationId, scope? })` returns `void`. When `scope` is supplied (`null` for unscoped), the invitation must match that exact scope or the call fails with `E_ACCOUNT_KIT_INVITATION_NOT_FOUND` before running `authorize.manageInvitation`. `authorize.manageInvitation` must allow the actor; the invitation row with that id is locked and deleted, only while it is unexpired, and its token can no longer be accepted. An expired row is treated as not found. A missing row throws `E_ACCOUNT_KIT_INVITATION_NOT_FOUND`; a refusal from `manageInvitation` throws `E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED`.

- The transaction calls `manageInvitation(actor, invitation, { trx })`. The managed error mapper presents both a denied action and a missing invitation as `E_ACCOUNT_KIT_INVITATION_NOT_FOUND` with status 404. Managed success returns 204. A lifecycle failure can surface after deletion commits.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
 A["Inviter chooses revoke on an invitation"] --> B{"Does this invitation exist and can the inviter manage it?"}
 B -->|No| C["Return missing-invitation or authorisation refusal"]
 B -->|Yes| D["Delete the invitation"]
 D --> E["A later acceptance with its token fails"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed route resolves actor and parses positive invitation ID"] --> A["invitations.revoke"]
  H["Host supplies authorised actor, invitation ID and optional expected scope"] --> A
  A --> B["Check capability and ID; lock and load actor; lock invitation row filtered by optional scope and check exact scope and expiry"]
  B --> C{"Unexpired row found?"}
  C -->|No| D["Throw E_ACCOUNT_KIT_INVITATION_NOT_FOUND"]
  C -->|Yes| P{"authorize.manageInvitation allows?"}
  P -->|No| N["Throw E_ACCOUNT_KIT_INVITATION_MANAGEMENT_DENIED"]
  P -->|Yes| E["Recheck expiry, delete row and commit"]
  E -->|Expired before deletion| D
  E --> F["Emit lifecycle event; return void or managed 204 on success; surface committed failure otherwise"]
```

**Code references:** [implementation](../src/invitation_management.ts), [`tests/invitations_revoke.spec.ts`](../tests/invitations_revoke.spec.ts), [managed revoke](../src/http/handlers_invitations.ts), [public error mapping](../src/error_identity.ts), [managed committed-failure response](../src/http/managed.ts)
