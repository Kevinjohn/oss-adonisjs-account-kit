# US-ACCOUNT-68 — Revoke a target account's sign-ins

As an application administrator, I want to end a target account's existing sign-ins so that anyone using them must authenticate again.

**Status:** Current when `sessionManagement` is enabled and `authentication` is configured
**Access:** The host authorises the administrator and selects the target account before calling the service.
**Entry:** Authenticated and authorised host code calls `authentication.sessions.revokeAllForUser({ userId, trx? })`.
**Documentation:** [Revoking sign-ins for another user](../docs/guide/signed-in-devices.md#revoking-sign-ins-for-another-user)
**Source:** [Sign-in registry](../src/session_management.ts)

## Acceptance criteria

- Supply the required target `userId` (string or number). Account Kit exposes this through its server-side service. The host provides any administration route or interface. A missing target throws `E_ACCOUNT_KIT_USER_NOT_FOUND`.
- The operation advances the target's credential revision, so old browser sessions fail their next Account Kit authentication check, and removes sign-in rows for the configured strategy, scoped to the configured provider type for access tokens. It also clears outstanding magic links and pending social proofs, callbacks and handoffs where their tables exist. Session registry rows are removed even under the access-token strategy. It returns `{ revokedCount }` for rows deleted from the configured strategy’s table, including expired rows still present. For access tokens, the count includes only rows for the configured provider type and excludes deleted session registry rows. A zero count still advances the revision. New sign-ins and other accounts' sign-ins can continue.
- Omit `trx` to let Account Kit own the transaction. Supply a top-level `trx` to share the transaction with host writes. On SQLite, use the transaction from `TransactionManager.run` or an Account Kit hook that holds the writer lock. With a supplied transaction, the count is provisional until commit. If revocation rejects, roll back the supplied transaction.
- The configured `onCredentialsChangedTransaction` hook runs after the revision write and row deletion, with operation `sign_out_everywhere`. After commit, Account Kit attempts the configured credential observer and then the `sessions.revoked_all` lifecycle observer. With a package-owned transaction, a follow-up failure is reported as `E_ACCOUNT_KIT_POST_COMMIT` by the service or the enclosing `TransactionManager.run`. For a valid transaction created directly by Lucid, `NODE_DEBUG=account-kit:transaction` exposes observer-failure diagnostics. Revocation remains in effect after a committed failure.

## User flow

```mermaid
flowchart TD
 A["Administrator selects a target account in the application"] --> B{"Does the application authorise this administrator?"}
 B -->|No| C["Refuse before calling Account Kit"]
 B -->|Yes| D["Request revocation for the target account"]
 D --> E{"Does revocation commit?"}
 E -->|No| F["Show the failure, including a missing target; roll back pending changes"]
 E -->|Yes| G["Existing sign-ins end; acknowledge the count for the configured credential strategy"]
 G -->|Follow-up fault| H["Report the follow-up fault with revocation still in effect"]
```

## Code flow

Scope: Account Kit's service starts after host authorisation and target selection. A caller that supplies `trx` owns the outer commit or rollback.

```mermaid
flowchart TD
 A["authentication.sessions.revokeAllForUser"] --> B["requireSessionManagement checks the capability and authentication configuration"]
 B -->|Unavailable| X["Propagate configuration refusal"]
 B -->|Available| C{"Supplied trx?"}
 C -->|No| D["Open transaction through transaction"]
 C -->|Yes| E["assertSQLiteWriterLock and require a top-level transaction"]
 E -->|Rejected| Y["Propagate transaction requirement failure"]
 E -->|Accepted| F["lockUser then users.findById for target"]
 D --> F
 F -->|Missing| G["Throw E_ACCOUNT_KIT_USER_NOT_FOUND"]
 F -->|Found| J["invalidateChangedCredentials clears pending social state and magic links, then advances credential revision"]
 J --> L["For access-token strategy delete rows matching account and configured token provider type, then delete account session rows"]
 L --> N["Run onCredentialsChangedTransaction; count deleted rows for active strategy"]
 G --> P["Account Kit rolls back its transaction or the caller rolls back a supplied transaction"]
 J -->|Write failure| P
 L -->|Delete failure| P
 N -->|Hook failure| P
 N -->|Own transaction| Q["Commit; settleCommitted retains any committed fault"]
 N -->|Supplied trx| R["Register afterTransactionCommit and return provisional revokedCount"]
 Q -->|Commit fails| P
 Q -->|Committed| T["announceSignOut attempts onCredentialsChanged then sessions.revoked_all"]
 R -->|Outer rollback| U["Discard revocation and its follow-ups"]
 R -->|Outer commit| T
 T -->|Own transaction and no follow-up fault| V["Return revokedCount"]
 T -->|Committed fault| W["Surface E_ACCOUNT_KIT_POST_COMMIT for package transactions or log a diagnostic for direct Lucid observers"]
```

**Code references:** [Public service wiring](../src/account_kit.ts), [revocation and observer calls](../src/session_management.ts), [credential revision](../src/credential_revision.ts), [transaction and after-commit handling](../src/transaction.ts), [follow-up errors](../src/effects.ts), [token owner scope](../src/access_token_owner.ts), [provider isolation tests](../tests/access_token_scope.spec.ts)
