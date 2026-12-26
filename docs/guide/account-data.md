<a id="account-export-and-deletion"></a>

# Account export and deletion

A signed-in user can download the personal data Account Kit holds, merged with your application's
data, and can permanently delete their account. Both need fresh re-authentication.

<animated-recording data-animation="../assets/demos/export-deletion.svg">
  <figure class="recording">
    <img src="../assets/demos/export-deletion_still.svg" alt="" />
    <figcaption>
      <p>Exporting account data after re-entering the password, then deleting the account; login fails afterwards</p>
    </figcaption>
  </figure>
</animated-recording>

The version-1 document keeps its `adonisjs-account-kit/export` format identifier across package
renames. The identifier describes the document format, independently of the installed package name.

## Configuration

Both capabilities are off by default and independent:

```ts
export default defineConfig({
  // ...
  enabled: ['passwordReset', 'dataExport', 'accountDeletion'],
  // Optional: your application's part of the export.
  exportAccountData: async (user, trx) => ({
    projects: await trx.from('projects').where('owner_id', user.id).select('id', 'name'),
  }),
  // Optional: delete or anonymise your rows before the user row goes.
  onAccountDeletingTransaction: async (user, trx) => {
    await trx.from('projects').where('owner_id', user.id).delete()
  },
  accountDeletion: { invitations: 'revoke' },
  notify: {
    // ...
    accountDeleted: async ({ id, email }) => {
      /* confirm the deletion to email */
    },
  },
})
```

- `accountDeletion` needs `users.delete(id, trx)` on the users adapter. The Lucid adapter has it;
  it deletes through the model, so model hooks run.
- `accountDeletion` needs `notify.accountDeleted`. `createMailNotifications` has the English "Your
  account was deleted" template.
- No migration is needed.

## Re-authentication

Both operations take `{ actorId, currentPassword?, recentProof? }`, like a password change:

- Accounts with a password send `currentPassword`.
- Password-less accounts send a single-use `recentProof` with purpose `account_export` or
  `account_delete`. Only a social provider that attests fresh authentication
  (`verifyFreshAuthentication`) can issue one. With the standard Ally adapters, the user sets a
  first password through password reset and then uses it.
- Every attempt, successful or not, uses the `identity:user` limit.
- A wrong password throws `E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED`; a wrong, used or expired proof throws
  `E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID`.

## Export

```ts
const document = await kit.accountData.export({ actorId, currentPassword })
```

If a follow-up fails after the export transaction commits, the service throws
`E_ACCOUNT_KIT_POST_COMMIT`. The complete document is available as `error.outcome.document` when
`error.outcome.kind === 'account_export'`. The managed route still sends the download and logs a
redacted diagnostic.

The document, version 1 (timestamps are ISO 8601 UTC strings):

```json
{
  "format": "adonisjs-account-kit/export",
  "version": 1,
  "generatedAt": "2026-10-18T12:00:00.000Z",
  "account": {
    "id": 1,
    "email": "person@example.com",
    "unverifiedEmail": null,
    "emailVerifiedAt": "2026-01-02T03:04:05.000Z",
    "hasPassword": true,
    "credentialsChangedAt": null
  },
  "socialIdentities": [
    {
      "provider": "github",
      "providerUserId": "12345",
      "email": "person@example.com",
      "emailVerified": true,
      "name": "Person",
      "nickname": "person",
      "avatarUrl": "https://avatars.example.com/u/12345",
      "confirmedAt": "2026-01-02T03:04:05.000Z",
      "createdAt": "2026-01-01T00:00:00.000Z"
    }
  ],
  "invitationsSent": [
    {
      "email": "friend@example.com",
      "role": "member",
      "scope": "team-a",
      "createdAt": "2026-10-01T00:00:00.000Z",
      "expiresAt": "2026-10-08T00:00:00.000Z"
    }
  ],
  "accessTokens": [
    {
      "id": 7,
      "name": "Laptop",
      "createdAt": "2026-10-01T00:00:00.000Z",
      "lastUsedAt": null,
      "expiresAt": null
    }
  ],
  "pending": { "passwordReset": false, "emailVerification": false, "emailChange": null },
  "application": { "projects": [] }
}
```

- `accessTokens` is present only for the `access_tokens` strategy. The `session` strategy with
  `sessionManagement` enabled has `sessions` instead: each signed-in device's `id`, `label`,
  `createdAt`, `lastSeenAt` and `expiresAt`.
- `credentialsChangedAt` is `null` when no `authentication` block is configured.
- `pending` says whether an unexpired password reset or email confirmation exists, and the address
  of a pending email change.
- `application` is what `exportAccountData` returned, passed through JSON, or `null` without the
  hook. Returning `undefined` or a value JSON cannot represent fails the export before it commits.
- The export never contains password hashes, token hashes, provider tokens, provider `meta`,
  magic sign-in links, or in-flight social sign-in state.
- The export reads only what the current configuration exposes. Rows kept from a previous
  authentication strategy or a disabled capability, such as access tokens after a switch to
  sessions or signed-in devices without `sessionManagement`, are deleted with the account but not
  exported. Deleting old access tokens needs an `authentication` config that still names their
  table and type.
- Export publishes no lifecycle event.

The export includes invitations sent by the account that have yet to expire. Pending proof fields
describe live proofs that still match the account's current address state. Each sent invitation
includes `scope`. Unscoped invitations use `null`. This is an additive
field in export version 1. Update any consumer that validates the exact invitation shape.

### Consistency

The export runs in one transaction that holds the user lock, so package data that changes under
that lock (the account, its proofs and identities) cannot change while it is read. Invitation
rows, pruning, and your application data are read as committed at the time of each query.

### Faults after commit

The only write is consuming the proof. If something fails after the commit, `export` still returns
the complete document. The managed route sends it and logs a `followup_failed` diagnostic.

## Deletion

```ts
await kit.accountData.delete({ actorId, currentPassword })
```

Configuration hooks may be class prototype methods. Account Kit retains the configuration
instance as `this`, so a deletion hook can read private fields.

In one transaction under the user lock:

1. Re-authenticate.
2. Run `onAccountDeletingTransaction(user, trx)`. Use only `trx`: the hook may run again when
   SQLite retries a busy transaction, so it must not call remote services. Throwing aborts the
   deletion and rolls everything back.
3. Delete the package rows explicitly, without relying on foreign-key cascades: social handoff
   codes, sensitive-action proofs, social sign-in state, social identities, password reset,
   email verification and sign-in link tokens. These rows are deleted even when their capability
   is disabled.
4. Delete the user's recorded sign-ins (`account_sessions`), including when authentication has
   since been disabled. With the `access_tokens` strategy,
   also delete the user's access tokens.
5. Handle invitations the user sent: `revoke` (default) deletes them; `keep` leaves them acceptable
   with no inviter.
6. Delete the user row through `users.delete`.

The Lucid adapter physically deletes an active user composed with
`@kevinjohn/adonisjs-lucid-soft-delete`'s `withSoftDeletes`. It calls the model's `forceDelete()`
when available, otherwise `delete()`, through the same transaction with model delete hooks.
A delete-hook failure rolls back the user deletion and package-row changes. Ordinary model
`delete()` calls outside this operation still soft-delete the user.

Account deletion uses the model's ordinary scoped lookups and re-authenticates the active account;
it does not look up already soft-deleted users for purging. The invitation retention option above
still applies: `keep` retains sent invitations with no inviter.

After the commit, `notify.accountDeleted({ id, email })` and the lifecycle event `account.deleted`
(`userId`, `operationId`) both run, even if one fails. A failed email throws `E_ACCOUNT_KIT_DELIVERY`; a
failed observer throws `E_ACCOUNT_KIT_POST_COMMIT`. Either way the account is gone: do not retry the
deletion.

### What stays your responsibility

Account Kit deletes only the rows it owns. Your application still owns:

- Its own tables, unless `onAccountDeletingTransaction` handles them.
- Other stores: files, caches, search indexes, analytics, and payment or email processors.
- Remember-me tokens and database-backed sessions. Session-store sessions fail on their next
  request because the user no longer exists.
- Logs and backups.

Grace periods, scheduled deletion and deletion by an operator are not included.

## Managed routes

With `managedRoutes.register`, add `dataExport` and `accountDeletion` to `enabled`:

| Method   | Path              | Body                                 | Success                    |
| -------- | ----------------- | ------------------------------------ | -------------------------- |
| `POST`   | `/account/export` | `{ currentPassword?, recentProof? }` | `200`, the export document |
| `DELETE` | `/account`        | `{ currentPassword?, recentProof? }` | `204`                      |

- Both routes are `limited`: unclaimed accounts can use them.
- The export response sets `Cache-Control: no-store` and
  `Content-Disposition: attachment; filename="account-export.json"`.
- A wrong password returns `403` with code `E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED`.
- With the session strategy, deletion destroys the caller's session, also when the email or an
  observer fails and the route answers `202 { committed: true }`. A session that cannot be
  destroyed is logged as `session_end_failed`; the deletion stands.
- With the access-token strategy, the bearer token was deleted with the account; the next request
  with it returns `401`.
