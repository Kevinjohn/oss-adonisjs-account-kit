/**
 * Options for `maintenance.prune` and `maintenance.pruneWithStatus`: rows per batch, the most
 * batches to run, and `dryRun` to count without deleting.
 */
export interface PruneInput {
  /** Rows deleted per batch. Default 100. */
  batchSize?: number
  /**
   * The most batches in one run, shared across all scanned tables (eight package tables, plus the
   * configured access-token table when `authentication.strategy` is `'access_tokens'`). Default
   * 100. Use at least nine on sustained-load schedules so each nonempty table receives a turn.
   * Each invocation starts at the first table again.
   */
  maxBatches?: number
  /** Count expired rows without deleting them. */
  dryRun?: boolean
}

/** How many expired rows `maintenance.prune` deleted, or would delete, per table. */
export interface PruneCounts {
  recovery: number
  invitations: number
  emailVerifications: number
  socialTransactions: number
  socialSensitiveProofs: number
  socialHandoffCodes: number
  /** Always zero. Pruning retains social identities. */
  socialIdentities: number
  loginLinks: number
  sessions: number
  accessTokens: number
}

/** Whether a table was fully scanned, stopped at the batch budget, not reached, or absent. */
export type PruneScanStatus = 'complete' | 'partial' | 'unvisited' | 'missing'

/** Scan completeness for one pruned table. */
export interface PruneTableScan {
  key: keyof PruneCounts
  status: PruneScanStatus
}

/** Counts and per-table scan completeness returned by `maintenance.pruneWithStatus`. */
export interface PruneResult {
  counts: PruneCounts
  scans: PruneTableScan[]
}
