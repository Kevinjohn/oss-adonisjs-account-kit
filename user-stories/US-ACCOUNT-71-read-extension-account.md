# US-ACCOUNT-71 — Read an account from an extension

As an application extension developer, I want to read an account through the host's configured adapter so that I can use the same account record as Account Kit.

**Status:** Current for trusted server-side extensions
**Access:** The host owns authorisation. The relevant adapter lookup must be implemented.
**Entry:** Call `kit.users.findById(id, trx?)` or `kit.users.findByEmail(email, trx?)`. For a protected read before a follow-up write, lock the account with `kit.users.lock(trx, userId)` and read in that same transaction.
**Documentation:** [Application-owned integration](../docs/guide/application-owned-integration.md)
**Source:** [Public users namespace](../src/account_kit.ts), [user row locking](../src/user_lock.ts)

## Acceptance criteria

- Supply a user ID or an already-normalised email. Each lookup forwards its arguments to the configured adapter and returns the account or `null`. Pass the existing transaction to see its uncommitted changes.
- A missing lookup method raises `E_ACCOUNT_KIT_INVALID_CONFIGURATION`.
- For a locked read, use the user's ID and the transaction that will perform the follow-up write. On SQLite, use a transaction that already holds the Kit writer lock, such as a transaction from `TransactionManager.run`, a package hook with that lock, or a caller transaction after a successful [current credential check](US-ACCOUNT-41-guard-host-write-with-current.md). The lock is held for the transaction's lifetime.

## User flow

```mermaid
flowchart TD
  A["Choose the account to read under the host's access policy"] --> B{"Does the read need to protect a follow-up write?"}
  B -->|Yes| C["Lock the account and look it up in the same transaction"]
  B -->|No| D["Look it up by ID or normalised email"]
  C --> E{"How did the lookup finish?"}
  D --> E
  E -->|Account| F["Use the account in the extension"]
  E -->|Missing| G["Handle the missing account under host policy"]
  E -->|Unsupported lookup| H["Correct the adapter configuration"]
```

## Code flow

```mermaid
flowchart TD
  A["Trusted extension uses AccountKit.users"] --> B{"Take a user lock first?"}
  B -->|Yes| C["users.lock(trx, userId) checks the SQLite writer transaction and calls lockUser"]
  C -->|Fails| X["Propagate lock failure"]
  C -->|Succeeds| D["users.findById or users.findByEmail"]
  B -->|No| D
  D --> E{"Configured adapter implements the lookup?"}
  E -->|No| F["Throw E_ACCOUNT_KIT_INVALID_CONFIGURATION"]
  E -->|Yes| G["Call adapter with ID or email and optional trx"]
  G --> H["Return the adapter's account or null"]
```

**Code references:** [Lookup wrappers](../src/account_kit.ts), [adapter contract](../src/types_foundation.ts), [user lock](../src/user_lock.ts), [SQLite writer transaction](../src/transaction.ts)
