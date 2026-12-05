# US-ACCOUNT-41 — Protect a host write with the current credential

As an application developer, I want a host-owned write to share Account Kit's current-credential transaction so that a tracked credential revocation cannot race that write.

**Status:** Current when authentication is configured
**Access:** Host authenticates and authorises the account before passing its `CurrentAccountInput`; all protected writes must use the transaction in which the credential was checked.
**Entry:** Use `authentication.withCurrent(current, async ({ account, signInId, trx, readCredentialRevision }) => ...)` for a Kit-owned transaction or `authentication.currentInTransaction(current, trx)` inside an existing host transaction.
**Documentation:** [Protected requests](../docs/guide/authentication.md#protected-requests), [existing transaction](../docs/guide/authentication.md#verifying-a-credential-in-an-existing-transaction)
**Source:** [`src/authentication.ts`](../src/authentication.ts), [`CurrentAccountInput`](../src/types_authentication.ts), [`TokenId`](../src/types_foundation.ts)
**Coverage:** [`tests/session_management.spec.ts`](../tests/session_management.spec.ts), [`tests/authentication.spec.ts`](../tests/authentication.spec.ts), [caller-owned transaction tests](../tests/current_in_transaction.spec.ts)

## Acceptance criteria

- `withCurrent` returns the callback result. It checks the current account and credential, then runs the callback under the same transaction. `CurrentAccountInput.tokenId` uses public `TokenId` (`number | string`) and is checked with the user and configured provider type; a colliding user ID cannot identify another account's token. Both paths lock the account before the credential check and any sign-in row lock, and refresh tracked session activity after that lock step. Token checks and locks use the configured provider type and account. For non-SQLite databases it rechecks and locks the token or tracked-session row before the callback, refusing if it has disappeared or no longer matches the current credential. For a tracked session, the locked recheck includes the handle, account and effective expiry, including any absolute deadline; `signInId` is present only for a tracked session sign-in. SQLite serialises writers instead of locking a sign-in row. With session management disabled there is no registry row to lock. The callback can call `readCredentialRevision()` to read the live revision in the same transaction.
- A callback error rolls back Kit and callback writes. Keep callback work database-only and retry-safe, and acquire host row locks inside the callback. Where a tracked sign-in row is locked, concurrent logout/token deletion waits for this transaction; do not assume a universal logout-wait guarantee for untracked sessions or every database.

- `currentInTransaction` takes the same guard-derived input and a live, uncompleted Lucid transaction. It rejects a completed transaction or a non-transaction client before checking credentials. On SQLite it acquires the Kit writer lock on that transaction when needed. If acquisition fails, the error reaches the caller before account verification or the protected write. It returns the same projection as `current`, including for inactive accounts, and propagates a refusal so the caller can abort its protected write. The caller owns commit, rollback and transaction retries.
- After a transaction has committed, a follow-up failure can be reported as a committed fault. Reconcile the persisted state before deciding how to recover. See the [transaction engine](../src/transaction.ts) and [transaction tests](../tests/transaction.spec.ts).

## User flow

```mermaid
flowchart TD
 A["Host begins account-scoped write"] --> B{"Is the current sign-in still valid?"}
 B -->|No| C["Refuse before host write"]
 B -->|Yes| D["Lock sign-in row when supported and present; run host write in supplied transaction"]
 D --> O{"Who owns the transaction?"}
 O -->|Account Kit| E{"Does the write transaction commit?"}
 O -->|Host application| P["Host commits or rolls back its own transaction"]
 E -->|No| F["Roll back the transaction and return the error"]
 E -->|Yes| G["Commit account-scoped result"]
 G -->|Follow-up fault| Y["Reconcile committed change before recovery"]
```

## Code flow

The Kit-owned callback uses the supplied `trx`. The caller-owned path reuses its existing `trx`. See [US-ACCOUNT-39](US-ACCOUNT-39-current-account.md) for shared account and sign-in checks.

```mermaid
flowchart TD
 A["authentication.withCurrent(current, run)"] --> KA["Open Kit transaction"]
 KA -->|Open| B["requireCurrentAccountAndSession locks account and checks guard evidence and canAccess"]
 OA["authentication.currentInTransaction(current, trx)"] --> OT{"Is trx a live transaction?"}
 OT -->|No| OR["Throw RuntimeException"]
 OT -->|Yes| OW["ensureSQLiteWriterLock reuses or acquires writer lock where needed"]
 OW -->|Ready| B
 OW -->|Writer lock fails| HR["Propagate error; host owns rollback and retry"]
 KA -->|Transaction opening fails| KR["Kit transaction handles cleanup and eligible SQLite retries"]
 B -->|Validation failure| V0["Throw current-account error before host write"]
 B --> C{"Non-SQLite and token or tracked-session ID available?"}
 C -->|Yes| D["Lock token or tracked session row"]
 D --> V{"Token ID, owner and provider type match, or tracked session is live?"}
 V -->|No| X["Throw E_ACCOUNT_KIT_INVALID_SESSION before host write"]
 V0 --> RD{"Who owns the transaction?"}
 X --> RD
 RD -->|Host transaction| HR
 RD -->|Kit transaction| H
 C -->|No| E["Continue under transaction/account lock; SQLite serialises writers"]
 V -->|Yes| T["Refresh tracked session activity in trx when present"]
 E --> T
 T -->|Host transaction| AR["Return current account projection; caller owns write, commit and rollback"]
 T -->|Kit transaction| F["Invoke run({ account, signInId?, trx, readCredentialRevision })"]
 F --> G{"Callback resolves?"}
 G -->|No| H["Roll back; preserve the primary error and report any rollback failure"]
 G -->|Yes| I["Attempt commit"]
 I -->|Success| U["Return callback result"]
 I -->|Pre-commit fault| H
 I -->|Committed fault| J["Report fault without replay"]
```

**Code references:** [`withCurrent`, `currentInTransaction` and `lockSignIn`](../src/authentication.ts), [`CurrentAccountInput`](../src/types_authentication.ts), [`TokenId`](../src/types_foundation.ts), [token owner/provider scope](../src/access_token_owner.ts), [transaction engine and SQLite writer lock](../src/transaction.ts), [session refresh](../src/session_tracking.ts), [owner/type collision coverage](../tests/access_token_scope.spec.ts), [`protected requests guide`](../docs/guide/authentication.md#protected-requests)
