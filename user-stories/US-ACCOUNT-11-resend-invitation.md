# US-ACCOUNT-11 — Resend an invitation

As an authorised inviter, I want to issue a fresh invitation delivery for an eligible recipient so that I can recover a link without changing host authorisation.

**Status:** Current when the host explicitly enables the opt-in `invitations` capability
**Access:** Host authorisation callbacks and configured resend limits apply. An optional exact `scope` precondition is checked before invitation-management authorisation and budget consumption.
**Entry:** Host calls `invitations.resend({ actorId, invitationId, scope? })` or mounts `account.invitation.resend` (POST `account/invitations/:id/resend`, active access by default).
**Documentation:** [usage.md](../docs/guide/usage.md)
**Source:** [`src/invitation_management.ts`](../src/invitation_management.ts)
**Coverage:** [`tests/invitations_resend_revoke.spec.ts`](../tests/invitations_resend_revoke.spec.ts), [`tests/invitations_manual_delivery.spec.ts`](../tests/invitations_manual_delivery.spec.ts)

## Acceptance criteria

- **Inputs and result:** `invitations.resend({ actorId, invitationId, scope? })` returns the refreshed invitation. When `scope` is supplied (`null` for unscoped), the invitation must match that exact scope or the call fails with `E_ACCOUNT_KIT_INVITATION_NOT_FOUND` before running `authorize.manageInvitation` or spending resend budgets. `authorize.manageInvitation` and `authorize.invite` for its role must allow the action; the service rotates the link and follows configured limits.

- The positive invitation ID must identify an unexpired row; an expired or missing row is refused as not found. The service checks `manageInvitation(actor, invitation, { trx })` and `invite(actor, role, { scope, trx })` and confirms that the recipient remains unregistered before spending resend budgets, then rechecks these conditions before rotating the link. Once rotated, the old link is invalid even if delivery fails. Managed success returns 200 with `{ id }`.
- A trusted host can pass `{ deliver: 'manual' }` as the second argument to receive `{ invitation, url }` with no email sent, under the same permissions, limits and lifecycle event. If a follow-up fails after commit the error carries no URL; resend again when permitted. Managed resend never returns the URL.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
 A["Inviter selects an invitation to resend"] --> B{"Is the invitation available and resend permitted within limits?"}
 B -->|No| C["Refuse resend without issuing a new link"]
 B -->|Yes| D["Replace the old link and email the new one or return it for manual delivery"]
 D -->|Delivery fails| E["Old link stays invalid; retry resend when permitted"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed route resolves actor and parses positive invitation ID"] --> A["invitations.resend"]
  H["Host supplies authorised actor, invitation ID and optional expected scope"] --> A
  A --> B["Check capability and ID; load actor; require optional exact scope, then preflight unexpired row, both permissions and recipient availability in a locking transaction"]
  B -->|Refused| D["Surface error without issuing new link"]
  B -->|Accepted| T["Consume actor and invitation resend budgets"]
  T --> C["Transaction re-locks actor and row, rechecks both permissions and checks recipient email remains unregistered"]
  C -->|Refused| D
  C -->|Accepted| E["Replace hash and expiry and update timestamp; reload row and commit"]
  E --> F["Deliver new link unless delivery is manual and emit lifecycle event; return Invitation, Invitation and URL for manual delivery, or managed 200 with ID, or surface committed failure"]
```

**Code references:** [implementation](../src/invitation_management.ts), [`tests/invitations_resend_revoke.spec.ts`](../tests/invitations_resend_revoke.spec.ts), [managed resend](../src/http/handlers_invitations.ts), [managed committed-failure response](../src/http/managed.ts)
