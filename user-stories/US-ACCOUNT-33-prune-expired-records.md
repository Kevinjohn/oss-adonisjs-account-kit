# US-ACCOUNT-33 — Prune expired records

As an application operator, I want to remove eligible expired rows in bounded batches so that I can control storage growth without deleting accounts or host records.

**Status:** Operator
**Access:** Explicit scheduled invocation; dry-run is available; batch limits come from the run flags or `prune` input (both default to 100, range 1–1000), not from configuration.
**Entry:** Run `account-kit:prune [--dry-run] [--batch-size] [--max-batches]`, or call the public `AccountKit.maintenance.prune({ batchSize?, maxBatches?, dryRun? })` or `AccountKit.maintenance.pruneWithStatus({ batchSize?, maxBatches?, dryRun? })` from a scheduled host job; the command and `maintenance.pruneWithStatus` use `pruneExpiredWithScanStatus`, while `maintenance.prune` uses the counts-only `pruneExpired` wrapper around the same scan.
**Documentation:** [operations.md](../docs/guide/operations.md)
**Source:** [`commands/prune.ts`](../commands/prune.ts), [`src/maintenance.ts`](../src/maintenance.ts)
**Coverage:** [`tests/maintenance.spec.ts`](../tests/maintenance.spec.ts)

## Acceptance criteria

- **Inputs and result:** `account-kit:prune` accepts `--dry-run`, `--batch-size` and `--max-batches`, and `maintenance.prune` / `maintenance.pruneWithStatus` take the matching `dryRun`, `batchSize` and `maxBatches` options (all optional); invalid values throw `InvalidArgumentsException`. Batch values are integers from 1 to 1,000, with defaults of 100. Reported counts (`PruneCounts`) cover this run only; `max-batches` is shared across all tables and dry-run batches use the same budget. It reports eligible rows in dry-run or rows actually deleted across the package's proof and browser sign-in tables, plus expired access tokens (`PruneCounts.accessTokens`, scoped to `authentication.tokenType`) when `authentication.strategy` is `'access_tokens'`. `maintenance.pruneWithStatus` also returns per-table scan completeness (`scans`). The compatibility count for social identities remains zero.
- Both entry points pass `sessionManagement` (`idleExpiry` and optional `absoluteExpiry`) so tracked browser sign-ins are counted or deleted when their stored expiry has passed, when `last_seen_at <= idleCutoff` under the current [idle expiry](../docs/guide/signed-in-devices.md#configuration), or when `created_at <= createdCutoff` under the configured [absolute expiry](../docs/guide/signed-in-devices.md#configuration). This also covers older rows whose stored expiry is still in the future after either limit is shortened. Other scanned proof rows use their stored expiry. Pending social identities survive proof expiry so an unclaimed account can request fresh activation with its original provider and subject.
- Both entry points check that every package table exists before deleting anything. A missing table is skipped (zero in the counts) and the command reports it as `Table missing`; the other tables are still pruned.

## User flow

```mermaid
flowchart TD
 A["Operator starts bounded prune run"] --> B{"Is dry-run selected?"}
 B -->|Yes| C["Count eligible expired rows without deleting"]
 B -->|No| D["Recheck eligibility and delete rows in batches"]
 C --> E["See per-table counts (the command prints them)"]
 D --> E
 E --> F{"Did run reach batch cap?"}
 F -->|Yes| G["Schedule another bounded run if rows remain"]
 F -->|No| H["Finish maintenance run"]
```

## Code flow

Scope: this is the Account Kit service/command path. Host UI, route policy and external systems remain host-owned unless named.

```mermaid
flowchart TD
 A["account-kit:prune resolves config and passes sessionManagement (idleExpiry, optional absoluteExpiry) and authentication"] --> S["pruneExpiredWithScanStatus"]
 MS["maintenance.pruneWithStatus passes configured sessionManagement (idleExpiry, optional absoluteExpiry) and authentication"] --> S
 M["maintenance.prune passes configured sessionManagement (idleExpiry, optional absoluteExpiry) and authentication"] --> W["pruneExpired wrapper"]
 W --> S
 S --> B{"Valid batchSize and maxBatches?"}
 B -->|No| X["Throw InvalidArgumentsException before scanning"]
 B -->|Yes| C["Capture expiry cutoff, token cutoff, optional idleCutoff (last_seen_at <= idleCutoff), and optional createdCutoff (created_at <= createdCutoff)"]
 C --> Q["Probe every package table (and tokenTable for access_tokens); mark absent ones missing"]
 Q --> P["selectExpiredRows pages expired proofs, sessions (expires_at <= cutoff, last_seen_at <= idleCutoff, or created_at <= createdCutoff), and configured access tokens in present tables"]
 P --> D{"dryRun?"}
 D -->|Yes| E["Recheck eligibility and count; no deletes"]
 D -->|No| F["Delete only rows still eligible; count actual removals"]
 E --> G["Return per-table counts (including accessTokens) and scan status"]
 F --> G
 G --> H{"Caller?"}
 H -->|account-kit:prune| I["Command prints counts with partial, not-scanned or table-missing indicators"]
 H -->|maintenance.pruneWithStatus| K["Return counts and per-table scan status"]
 H -->|maintenance.prune| J["pruneExpired returns only the counts"]
```

**Code references:** [implementation](../commands/prune.ts), [`pruneExpired`](../src/maintenance.ts), [`maintenance` service](../src/account_kit.ts), [`tests/maintenance.spec.ts`](../tests/maintenance.spec.ts)
