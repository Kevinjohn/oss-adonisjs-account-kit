# US-ACCOUNT-18 — Export account data

As an account holder, I want to download a JSON export of account data so that I can receive package-held and host-supplied account information.

**Status:** Current when `dataExport` is enabled
**Access:** Recent password/sign-in proof required. The host may supply `exportAccountData`; without it, the export's `application` value is `null`.
**Entry:** Host calls `accountData.export` or mounts `account.data.export` (POST `account/export`, limited access).
**Documentation:** [account-data.md](../docs/guide/account-data.md)
**Source:** [`src/account_export.ts`](../src/account_export.ts), [`src/session_expiry.ts`](../src/session_expiry.ts)
**Coverage:** [`tests/account_export.spec.ts`](../tests/account_export.spec.ts)

## Acceptance criteria

- **Inputs and result:** `accountData.export({ actorId, currentPassword?, recentProof? })` returns the version 1 JSON export. Password accounts prove the current password; password-less accounts use purpose-bound `account_export` proof and require `socialAuthentication`. When supplied, `exportAccountData` contributes application data; otherwise `application` is `null`. The operation also consumes the user throttle budget and, for social-only proof, consumes a one-use proof transactionally; it does not change account fields.

- The access-token metadata includes only rows owned by the account for the configured provider type. The callback receives the current user and transaction and must return JSON-serialisable data. The managed handler validates proof fields from the request body. Managed success returns the document as a 200 `account-export.json` attachment with `Cache-Control: no-store`. If a post-commit fault occurs after the document is complete, the service throws `E_ACCOUNT_KIT_POST_COMMIT` carrying the document; the managed handler records a diagnostic and still sends it.
- When tracked browser sessions are included, each `expiresAt` is the effective deadline: the earlier of stored expiry and `last_seen_at + idleExpiry`, capped by `created_at + absoluteExpiry` when configured. Current session policy applies to existing rows when either duration is set or shortened; export includes the computed deadline without filtering expired rows.

## User flow

```mermaid
flowchart TD
 A["Account holder requests export and proves identity"] --> B{"Does current password or account_export proof pass?"}
 B -->|No| C["Refuse export without returning account data"]
 B -->|Yes| D["Return package-held fields and host export callback data as JSON"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed export resolves actor and validates proof fields from request.body()"] --> A["accountData.export"]
  H0["Host supplies authorised actor and identity proof"] --> A
  A --> B["Check capability, throttle actor and confirm proof for account_export in transaction"]
  B -->|Refused| D["Return no export data; roll back if transaction began"]
  B -->|Accepted| E["Read package metadata after any proof consumption; scope token metadata to the account and configured provider type"]
  E --> F{"Host export callback configured?"}
  F -->|Yes| G["Invoke exportAccountData(user, trx) and serialise result"]
  F -->|No| H["Set application to null"]
  G -->|Callback error or invalid JSON| D
  G -->|Success| I["Commit and settle transaction"]
  H --> I
  I -->|No post-commit fault| R["Return document"]
  I -->|Post-commit fault| X["Throw E_ACCOUNT_KIT_POST_COMMIT carrying document"]
  R -->|Managed| J["Return no-store 200 attachment"]
  X -->|Managed| K["Report fault diagnostically and recover document"]
  K --> J
```

**Code references:** [implementation](../src/account_export.ts), [effective session expiry](../src/session_expiry.ts), [`tests/account_export.spec.ts`](../tests/account_export.spec.ts), [managed account data](../src/http/handlers_account_data.ts), [actor confirmation](../src/actor_confirmation.ts), [token owner scope](../src/access_token_owner.ts), [provider isolation tests](../tests/access_token_scope.spec.ts)
