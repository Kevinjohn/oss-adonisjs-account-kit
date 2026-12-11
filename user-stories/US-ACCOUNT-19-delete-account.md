# US-ACCOUNT-19 — Delete an account

As an account holder, I want to close the account after proving identity so that the configured data-retention policy and host cleanup are applied in one transaction.

**Status:** Current when `accountDeletion` is enabled
**Access:** Current password required for password accounts, or purpose-bound `account_delete` recent proof for password-less accounts, which also requires `socialAuthentication` to be enabled (otherwise `E_ACCOUNT_KIT_NO_PASSWORD`); host defines and implements deletion callback for application-owned rows/retention.
**Entry:** Host calls `accountData.delete` or mounts `account.delete` (DELETE `account`, limited access).
**Documentation:** [account-data.md](../docs/guide/account-data.md)
**Source:** [`src/account_deletion.ts`](../src/account_deletion.ts)
**Coverage:** [`tests/account_deletion.spec.ts`](../tests/account_deletion.spec.ts)

## Acceptance criteria

- **Inputs and result:** `accountData.delete({ actorId, currentPassword?, recentProof? })` returns `void`. Password accounts prove the current password; password-less accounts use purpose-bound `account_delete` proof and need `socialAuthentication` enabled; without it they are refused with `E_ACCOUNT_KIT_NO_PASSWORD`, even when a proof is supplied. The configured transaction callback handles application-owned rows before package/user deletion.
- Sent invitations follow `accountDeletion.invitations`: the default `revoke` deletes them; `keep` clears their `inviter_id` and retains them with their existing expiry. Other account-owned package rows and the user are deleted in the same transaction. The token table is cleaned for the account and configured provider type under access-token authentication. Under session authentication, the same cleanup runs if the configured token table still exists, including after a strategy switch.
- Managed deletion validates proof fields from the request body and returns 204 on success. The session handler attempts browser session termination after commit, including when a committed follow-up failure is surfaced.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
 A["Account holder confirms deletion and proves identity"] --> B{"Does current password or account_delete proof pass?"}
 B -->|No| C["Refuse; user and data remain"]
 B -->|Yes| D["Run host cleanup and remove account-owned package rows in a transaction"]
 D --> I{"Sent invitation policy?"}
 I -->|Default revoke| V["Delete sent invitations"]
 I -->|Keep| K["Detach inviter; retain sent invitations and expiry"]
 V --> U["Delete user and commit"]
 K --> U
 U --> E["After commit send deletion notice; delivery failure does not restore account"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed deletion resolves actor and validates proof fields from request.body()"] --> A["accountData.delete"]
  H0["Host supplies authorised actor and identity proof"] --> A
  A --> B{"Capability enabled and users.delete available?"}
  B -->|No| D0["Refuse before spending throttle"]
  B -->|Yes| T["Consume identity:user budget"]
  T --> C["Transaction locks actor and confirms password or account_delete proof"]
  C -->|Refused| D["Abort transaction; user remains"]
  C -->|Accepted| E["Run onAccountDeletingTransaction; delete account-owned rows and matching provider-type tokens from configured token table when applicable"]
  E -->|Error| D
  E -->|Success| INV{"accountDeletion.invitations?"}
  INV -->|keep| KEEP["Clear inviter_id; retain sent invitations and expiry"]
  INV -->|Default revoke| REVOKE["Delete sent invitations"]
  KEEP --> USER["Delete user in the same transaction"]
  REVOKE --> USER
  KEEP -->|Error| D
  REVOKE -->|Error| D
  USER -->|Error| D
  USER -->|Success| F["Commit deletion"]
  F --> G["Run deletion notice and lifecycle event; return void or committed error"]
  G -->|Managed| H["Attempt browser session termination; log any cleanup failure and preserve 204 or prior committed fault"]
```

**Code references:** [implementation](../src/account_deletion.ts), [`confirmActor`](../src/actor_confirmation.ts), [`tests/account_deletion.spec.ts`](../tests/account_deletion.spec.ts), [managed account data](../src/http/handlers_account_data.ts), [session termination](../src/http/session_end.ts), [package-owned rows](../src/user_rows.ts), [managed committed-failure response](../src/http/managed.ts)
