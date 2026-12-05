# US-ACCOUNT-07 — Update configured profile fields

As a signed-in account holder, I want to change profile fields accepted by the host configuration so that I can keep account details current.

**Status:** Current when `emailPasswordManagement` is enabled
**Access:** Current account; host defines allowed fields, mapping and request authorisation.
**Entry:** Host calls `emailPasswordManagement.updateProfile` or mounts `account.profile.update` (PATCH `account/profile`, limited access).
**Documentation:** [account-operations.md](../docs/guide/account-operations.md)
**Source:** [`src/profile_update.ts`](../src/profile_update.ts), [`UpdateProfileInput`](../src/types_operations.ts)
**Coverage:** [`tests/credentials_profile.spec.ts`](../tests/credentials_profile.spec.ts)

## Acceptance criteria

- **Inputs and result:** `emailPasswordManagement.updateProfile({ actorId, email?, registrationData?, currentPassword?, recentProof?, keepCurrent? })` returns the account, with a `revision` when an inactive-address correction preserves a current credential and authentication is configured. At least `email` or `registrationData` must be supplied; profile values are untrusted and mapped by configured registration fields. Every update requires current password or social-only recent proof, including a registrationData-only update. The proof purpose is `email_change` and the password-less path requires `socialAuthentication`. See [email branches](US-ACCOUNT-06-change-email.md) for updates that include email.
- Supplying mapped profile fields when the adapter lacks `updateRegistrationData` refuses the whole transaction, including any accompanying email change.
- For an inactive-address correction that uses `keepCurrent`, `tokenId` has type `TokenId` (`number | string`). Under access-token authentication, revocation is scoped to the actor and configured `authentication.tokenType` before keeping that token ID. A token owned by another account or type is not affected; an ID that matches none of the actor's tokens of the configured type preserves none of them.
- The managed default validator accepts optional `email`, `registrationData`, `currentPassword` and `recentProof`. A host may replace the validator. Managed success returns 200 with the represented account.
- If the managed write recognises a committed follow-up failure, it returns 202 with `{ committed: true }`.

## User flow

```mermaid
flowchart TD
 A["Account holder submits configured profile fields"] --> B{"Did caller provide email or registrationData?"}
 B -->|No| C["Reject empty update without writing"]
 B -->|Yes| D{"Are mapped fields and current identity proof accepted?"}
 D -->|No| E["Return validation or identity refusal"]
 D -->|Yes| F["Save mapped profile fields; apply email branch described in US-ACCOUNT-06"]
```

## Code flow

```mermaid
flowchart TD
  M["Managed profile update resolves current account and validates default or host fields"] --> A["emailPasswordManagement.updateProfile"]
  H0["Host supplies authorised actor and profile input"] --> A
  A --> B["Reject empty or invalid email input; map supplied registrationData and throttle actor"]
  B --> C["Transaction confirms actor for email_change"]
  C -->|Refused| E["Abort transaction"]
  C -->|Accepted| D["Validate adapter support and write supplied mapped fields"]
  D -->|Supplied fields unsupported| E
  D -->|Accepted| G{"Email supplied?"}
  G -->|No| H["Reload account and commit without delivery"]
  H -->|Committed fault| F["Service propagates committed fault; managed wrapper reports it and returns 202 committed acknowledgement"]
  G -->|Yes| I["Apply the shared email branches in US-ACCOUNT-06 in the same transaction"]
  I --> J["Commit and return account or surface follow-up failure; inactive correction keeps only the matching caller handle or actor/type-scoped token ID and may refresh the managed session on committed error"]
  H -->|Managed success| R["Managed handler returns represented account"]
  J -->|Managed success| R
```

**Code references:** [implementation](../src/profile_update.ts), [`TokenId` and `keepCurrent`](../src/types_operations.ts), [shared credential invalidation](../src/credential_revision.ts), [token owner and provider-type scope](../src/access_token_owner.ts), [email branches](US-ACCOUNT-06-change-email.md#code-flow), [`tests/credentials_profile.spec.ts`](../tests/credentials_profile.spec.ts), [owner/type collision coverage](../tests/access_token_scope.spec.ts), [managed profile update](../src/http/handlers_email_password_management.ts), [managed committed-failure response](../src/http/managed.ts)
