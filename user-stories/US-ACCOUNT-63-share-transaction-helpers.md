# US-ACCOUNT-63 — Share transaction and timestamp helpers

As a package consumer, I want to use Account Kit’s transaction helpers so that my database integration shares its locking and timestamp conventions.

**Status:** Current

**Access:** Application-owned database integration.

**Entry:** `@kevinjohn/adonisjs-account-kit/transaction`

**Documentation:** [Transaction helpers](../docs/guide/application-owned-integration.md#transaction-helpers-for-packages-built-on-account-kit), [Revoking sign-ins in a caller transaction](../docs/guide/signed-in-devices.md#revoking-sign-ins-for-another-user)

**Source:** [src/transaction/main.ts](../src/transaction/main.ts), [src/transaction_manager.ts](../src/transaction_manager.ts)

**Coverage:** [tests/transaction_export.spec.ts](../tests/transaction_export.spec.ts), [tests/transaction_sqlite.spec.ts](../tests/transaction_sqlite.spec.ts)

## Acceptance criteria

- Construct `new TransactionManager(db)` and call `manager.run(callback)` for a top-level transaction. Use the supplied `trx` for database operations. A nested package transaction or Lucid connection already in a transaction is rejected. MySQL uses `READ COMMITTED` on a UTC-configured connection.
- `manager.lockRow(trx, table, id)` uses a row lock on PostgreSQL and MySQL. On SQLite it requires a transaction that already holds the Kit writer lock. Obtain it through `manager.run`, an Account Kit hook with that lock, or a successful [current credential check in the same caller-owned transaction](US-ACCOUNT-41-guard-host-write-with-current.md). The writer lock requires the migrated singleton row, and a missing table or row aborts the transaction.
- Write timestamps with `sqlTimestamp(trx, at)` and pass an explicit Luxon `DateTime`. Read the stored value as a UTC Luxon `DateTime` with `readTimestamp(value)` or as an ISO 8601 UTC string with `readIsoTimestamp(value)`. Both readers return `null` for a missing value.
- A retryable SQLite busy failure before commit can rerun the database-only callback. When the callback passes `trx` to `kit.authentication.sessions.revokeAllForUser`, only the committed attempt runs the package’s queued revocation observers. `manager.run` resolves with the callback result after committed follow-ups finish. A post-commit failure throws `E_ACCOUNT_KIT_POST_COMMIT`. Avoid replaying the committed writes.

## User flow

```mermaid
flowchart TD
    A["Consumer runs database work with the supplied transaction"] --> B{"Transaction committed?"}
    B -->|No| D["Inspect the failure"]
    B -->|Yes| F{"Any failure after commit?"}
    F -->|No| C["Receive callback result"]
    F -->|Yes| E["Handle the failure and avoid replaying committed writes"]
```

## Code flow

The flow starts at `TransactionManager.run`. See [revocation in a caller transaction](../docs/guide/signed-in-devices.md#revoking-sign-ins-for-another-user) for the behavior when a top-level Lucid transaction owns the commit.

```mermaid
flowchart TD
    A["TransactionManager.run(callback) delegates to transaction(db, callback)"] --> N{"Nested or already transactional connection?"}
    N -->|Yes| X["Reject before calling callback"]
    N -->|No| S{"SQLite?"}
    S -->|Yes| L["Begin SQLite attempt and acquire writer lock through the migrated singleton"]
    S -->|No| T["Begin transaction with UTC and READ COMMITTED requirements on MySQL"]
    L --> R["Reset follow-up queue and run callback with trx"]
    T --> R
    R -->|Revocation called with trx| P["afterTransactionCommit queues the revocation observers"]
    R -->|Callback returns| B{"Database confirms commit?"}
    P -->|Callback returns| B
    L -->|Failure| D
    T -->|Failure| D
    R -->|Callback rejects| D
    P -->|Callback rejects| D
    B -->|No| D["Roll back an open transaction and handle cleanup"]
    D --> K{"Retryable SQLite busy before deadline?"}
    K -->|Yes| L
    K -->|No| U["Propagate pre-commit failure"]
    B -->|Yes| J["Finish commit listeners and cleanup, retaining any failures"]
    J --> Q["Run queued follow-ups for the committed attempt and collect failures"]
    Q --> F{"Any post-commit failure?"}
    F -->|No| C["Return callback result"]
    F -->|Yes| E["Throw E_ACCOUNT_KIT_POST_COMMIT"]
```

**Code references:** [Public transaction exports](../src/transaction/main.ts), [TransactionManager](../src/transaction_manager.ts), [Transaction and committed follow-ups](../src/transaction.ts), [Caller transaction revocation](../src/session_management.ts), [lockRow](../src/user_lock.ts), [Timestamp helpers](../src/timestamps.ts)
