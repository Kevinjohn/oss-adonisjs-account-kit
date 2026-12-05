# US-ACCOUNT-33 — Prune expired records

As an application operator, I want to remove eligible expired rows in bounded batches so that I can control storage growth without deleting accounts or host records.

**Status:** Operator
**Access:** Explicit scheduled invocation; dry-run is available; batch limits come from the run flags or `prune` input (both default to 100, range 1–1000), not from configuration.
**Entry:** Run `account-kit:prune [--dry-run] [--batch-size] [--max-batches]`, or call the public `AccountKit.maintenance.prune({ batchSize?, maxBatches?, dryRun? })` or `AccountKit.maintenance.pruneWithStatus({ batchSize?, maxBatches?, dryRun? })` from a scheduled host job; the command and `maintenance.pruneWithStatus` use `pruneExpiredWithScanStatus`, while `maintenance.prune` uses the counts-only `pruneExpired` wrapper around the same scan.
**Documentation:** [operations.md](../docs/guide/operations.md)
**Source:** [`commands/prune.ts`](../commands/prune.ts), [`src/maintenance.ts`](../src/maintenance.ts), [`sessionExpiryCutoff`](../src/session_expiry.ts), [`AccountKit.maintenance`](../src/account_kit.ts), [root-exported prune types](../index.ts)
**Coverage:** [`tests/maintenance.spec.ts`](../tests/maintenance.spec.ts)

## Acceptance criteria

- **Inputs:** `account-kit:prune` accepts `--dry-run`, `--batch-size` and `--max-batches`, and `maintenance.prune` / `maintenance.pruneWithStatus` take the matching `dryRun`, `batchSize` and `maxBatches` options (all optional); invalid values throw `InvalidArgumentsException`. Batch values are integers from 1 to 1,000, with defaults of 100.
- **Results:** Counts cover this run’s eligible rows in dry-run or rows actually deleted across selected proof and browser sign-in tables, plus expired access tokens (`PruneCounts.accessTokens`, scoped to `authentication.tokenType`) when access-token authentication is configured. `max-batches` is shared across the selected tables, including the configured token table; dry-run batches use the same budget. `maintenance.pruneWithStatus` returns `{ counts, scans }`, where each scan item has a table `key` and a `status` of `complete`, `partial`, `unvisited` (the batch budget ended before that table was scanned) or `missing`. Its compatibility `socialIdentities` scan item is marked `complete` although that table is not scanned or deleted; the `socialIdentities` count remains zero.
- Tracked browser sign-ins are eligible when their stored expiry has passed, when `last_seen_at <= idleCutoff` under the current [idle expiry](../docs/guide/signed-in-devices.md#configuration), or when `created_at <= createdCutoff` under the configured [absolute expiry](../docs/guide/signed-in-devices.md#configuration). This applies current policy to existing rows when either limit is set or shortened, even if stored expiry remains later. Other scanned proof rows use their stored expiry. Pending social identities survive proof expiry so an unclaimed account can request fresh activation with its original provider and subject.
- The scan probes each selected proof and browser sign-in table before scanning, plus the configured access-token table when access-token authentication is enabled. Missing tables are skipped with zero counts; `maintenance.pruneWithStatus` reports their status, and the command reports them as `Table missing`. Pending social identities are not scanned or deleted and retain their compatibility count of zero.

## User flow

```mermaid
flowchart TD
 A["Operator runs the command or schedules a host job to call maintenance pruning"] --> B{"Is dry-run selected?"}
 B -->|Yes| C["Count eligible expired rows without deleting"]
 B -->|No| D["Recheck eligibility and delete rows in batches"]
 C --> E{"Which result is available?"}
 D --> E
 E -->|Command| F["Review printed counts and scan markers"]
 E -->|Counts result| G["Read per-table counts; completion status is not returned"]
 E -->|Status result| H["Review counts and each table's scan status"]
 F --> I{"Any table is partial, unvisited or missing?"}
 H --> I
 I -->|Yes| J["Schedule another bounded run if rows remain"]
 I -->|No| K["Finish maintenance run"]
 G --> L["Use the scheduled batch budget for the next run; these counts do not establish completeness"]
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
 C --> Q["Probe selected proof/session tables and tokenTable when access_tokens is configured; mark absent tables missing"]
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

**Code references:** [command](../commands/prune.ts), [`pruneExpiredWithScanStatus` and result types](../src/maintenance.ts), [session expiry cutoffs](../src/session_expiry.ts), [public `AccountKit.maintenance` methods](../src/account_kit.ts), [root-exported prune types](../index.ts), [type definitions](../src/types_maintenance.ts), [`tests/maintenance.spec.ts`](../tests/maintenance.spec.ts)
