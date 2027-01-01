# US-ACCOUNT-54 — Check a custom user adapter contract

As an application integrator, I want to exercise my custom user adapter against Account Kit's contract so that I can find mapping, persistence and locking mismatches before relying on it.

**Status:** Current for adapter integration tests
**Access:** The test fixture needs an isolated disposable database, a unique email prefix, and callbacks for transactions, password verification, stored-password inspection and row-lock probes. The helper commits fixture records and may leave them after a failure or interruption.
**Entry:** Import `usersAdapterContract` from `@kevinjohn/adonisjs-account-kit/testing/adapter_contract` and pass the adapter plus the required fixture callbacks.
**Documentation:** [Custom adapter recipe](../docs/recipes/custom-adapter.md), [adapter guide](../docs/guide/adapters.md)
**Source:** [`src/testing/adapter_contract.ts`](../src/testing/adapter_contract.ts), [`package.json` export](../package.json)
**Coverage:** [`tests/lucid_adapter.spec.ts`](../tests/lucid_adapter.spec.ts), [`tests/drizzle_adapter.spec.ts`](../tests/drizzle_adapter.spec.ts), [`tests/prisma_adapter.spec.ts`](../tests/prisma_adapter.spec.ts), [`tests/sql_adapter.spec.ts`](../tests/sql_adapter.spec.ts)

## Acceptance criteria

- **Inputs and result:** `usersAdapterContract(fixture)()` runs with a `UsersAdapter`, transaction runner, `storedPassword`, `verifyPassword`, `acquireAccountLock`, `assertLockBlocksWriter`, and optional unique `emailPrefix`, registration data, string-ID setting and registration-update assertions. It resolves when the contract assertions pass; assertion failures reject. The helper exercises normalised lookup/create, password verification and non-plaintext storage, verification timestamps, update/rollback behaviour, optional prepared-hash and registration-update paths when supplied, deletion when supported, and the package-owned account lock through an independent writer. It is not a dry run: it commits fixture accounts and updates. Optional deletion removes only the inactive fixture and its recreation; the primary, any prepared-hash fixture and, when deletion is unsupported, the inactive fixture remain, and cleanup is not guaranteed after failure or interruption.
- **Environment and cleanup:** Run only against a dedicated disposable database with the same schema and connection arrangement as the adapter. Before reuse, remove all rows tied to the run's unique prefix or recreate the database, including after an interrupted test. A passing helper call is test evidence for the supplied fixture and database, not a claim that every application runtime combination was tested.

- If supplied, `resolveMetadata` must identify the stored user row under the package lock. The helper also exercises optional `listVisibleIds(after, limit)` against the full visible inventory and asserts that seeded users appear, pages respect the limit and IDs advance. When the adapter has `findByIds`, it must agree with `findById` for stored, string-form, repeated, uncommitted and unknown IDs.

## User flow

```mermaid
flowchart TD
 A["Integrator prepares disposable database and unique fixture prefix"] --> B{"Are transaction, verifier, password reader and lock probes wired to that database?"}
 B -->|No| C["Complete fixture wiring before running the contract"]
 B -->|Yes| D["Run usersAdapterContract with the custom adapter"]
 D --> E{"Do all adapter assertions pass?"}
 E -->|No| F["Inspect adapter or fixture mismatch and reset the disposable database"]
 E -->|Yes| G["Use the result as evidence for this adapter fixture and database"]
 G --> H["Remove prefixed fixture rows or recreate the database before reuse"]
```

## Code flow

Scope: the `usersAdapterContract` test helper and the fixture it receives. The integrator owns the adapter, the disposable database and fixture cleanup.

```mermaid
flowchart TD
 A["usersAdapterContract(fixture) returns a test function"] --> Z["Caller invokes the returned function"]
 Z --> B["Run create, normalised lookup, password and verification checks inside fixture transaction"]
 B --> C["Commit account; inspect stored password and check lookups, email updates, rollback and verification transactions"]
 C --> D["Invoke independent-writer probe with fixture's package account-lock callback"]
 D --> M["If resolveMetadata exists, lock and read the row in its named table"]
 M --> E["Check password updates, optional prepared-hash paths and inactive/pending-email behaviour"]
 E --> N["If findByIds exists, compare it with findById inside and outside a transaction"]
 N --> L["If listVisibleIds exists, page through visible IDs and check bounds, cursor and seeded rows"]
 L --> F["Run optional registration-update and supported deletion checks"]
 F --> G{"Do all assertions resolve?"}
 G -->|No| H["Reject with assertion or fixture error; committed fixture rows may remain"]
 G -->|Yes| I["Resolve; primary, any prepared-hash and any undeleted inactive fixture rows remain for caller cleanup"]
```

**Code references:** [`usersAdapterContract`](../src/testing/adapter_contract.ts), [custom adapter recipe](../docs/recipes/custom-adapter.md), [`Lucid fixture`](../tests/lucid_adapter.spec.ts), [`Drizzle fixtures`](../tests/drizzle_adapter.spec.ts), [`Prisma fixtures`](../tests/prisma_adapter.spec.ts), [`SQL fixtures`](../tests/sql_adapter.spec.ts)
