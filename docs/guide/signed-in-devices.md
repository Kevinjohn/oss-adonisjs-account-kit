# Signed-in devices

Users see where they are signed in and sign out one device, every other device, or everywhere.

## Configuration

`sessionManagement` is off by default and requires `authentication`:

```ts
export default defineConfig({
  // ...
  enabled: ['passwordReset', 'sessionManagement'],
  authentication: { strategy: 'session', guard: 'web' },
  sessionManagement: { idleExpiry: '30d', absoluteExpiry: '90d' },
})
```

Run `node ace configure @kevinjohn/adonisjs-account-kit` and `node ace migration:run` to create the
`account_sessions` table.

- `idleExpiry` (default `'30d'`) is how long a session sign-in lasts without use. It must be longer
  than five minutes. Shortening it takes effect on existing sign-ins immediately; access checks,
  listing, exports and pruning use the earlier of the stored expiry and `last_seen_at + idleExpiry`.
  It applies to the session strategy only; access tokens keep the expiry the token guard gives them.
- Optional `absoluteExpiry` sets a hard deadline from the original browser sign-in, even when
  the user stays active. Set it to at least `idleExpiry`. Enabling or shortening it takes effect
  on existing sign-ins immediately. Listing, exports and pruning use the same deadline. Omit it to
  keep sliding idle expiry alone. Access tokens keep their guard's expiry.
- With the session strategy, turning the capability on signs out every existing browser session
  once: those sessions have no sign-in record, and `current` rejects them.
- Turning the capability off signs no one out. Sessions signed in while it was on still carry
  their handle, and `current` keeps checking it against `account_sessions`: a revoked or expired
  sign-in stays out, a live one keeps working, and signing out still deletes its row. New sign-ins carry no handle. Keep the table
  while such sessions may exist; if it is dropped, those sessions are rejected and sign in again.

## Service API

```ts
// `current` is the same trusted input `kit.authentication.current` takes.
const signIns = await kit.authentication.sessions.list({ current })
const { current: wasMine } = await kit.authentication.sessions.revoke({ current, id })
const { count } = await kit.authentication.sessions.revokeOthers({ current })
await kit.authentication.sessions.revokeAll({ current })
```

Each entry of `list` is
`{ id, label, createdAt, lastSeenAt, expiresAt, current }`, newest first, without expired entries.
`label` is the text passed as `sessionLabel` at login; the managed routes pass the `User-Agent`
header. It is untrusted display text, truncated to 255 characters. To bind an application row to
the caller's sign-in when writing it, use `kit.authentication.withCurrent`, which passes that `id`
as `signInId` (see [Protected requests](authentication.md#protected-requests)).

```ts
await kit.authentication.login({ email, password, clientKey, sessionLabel }, guard)
```

- `revoke` throws `E_ACCOUNT_KIT_SESSION_NOT_FOUND` for an id that is unknown, malformed or belongs to another
  account. All three look the same. It returns `{ current: true }` when the caller revoked its own
  sign-in; end the caller's session then.
- `revokeOthers` keeps the caller signed in.
- `revokeAll` is a credential change (`sign_out_everywhere`): it advances the credential revision,
  so every session and token of the account stops working, and it runs `onCredentialsChanged`.
  End the caller's session afterwards.
- These self-service calls check the caller with `current` in the same transaction, so a revoked
  caller cannot manage sign-ins.
- Observer failures after the change has committed throw `E_ACCOUNT_KIT_POST_COMMIT`. Treat the change as
  done.

Lifecycle events: `sessions.revoked` (`userId`, `operationId`, `count`) for `revoke` and
`revokeOthers`, and `sessions.revoked_all` (`userId`, `operationId`) for `revokeAll`.

### Revoking sign-ins for another user

Authorise the operation in your application before calling this server-side API.

```ts
const { revokedCount } = await kit.authentication.sessions.revokeAllForUser({ userId })
```

With `sessionManagement` enabled, `revokeAllForUser` locks the target account and advances its
credential revision. The same transaction removes tracked browser sessions, access tokens when
that strategy is configured, outstanding sign-in links, and pending social proofs and callbacks.
Browser sessions fail their next authentication check, including sessions without a tracking row.
The AdonisJS session store retains its normal expiry and cleanup behaviour. New sign-ins and other
users' sign-ins continue to work.

`revokedCount` counts rows deleted from the configured strategy's sign-in table, including expired
rows still in that table. It is zero if there are no rows to delete. An unknown user ID throws
`E_ACCOUNT_KIT_USER_NOT_FOUND`.

Pass `trx` to share a top-level transaction with related application writes. On SQLite, use the
transaction from `TransactionManager.run` or an Account Kit hook so the writer lock is held.

```ts
await transactions.run(async (trx) => {
  const { revokedCount } = await kit.authentication.sessions.revokeAllForUser({ userId, trx })
  await trx
    .table('session_revocation_audit')
    .insert({ user_id: userId, revoked_count: revokedCount })
})
```

The configured credential hook receives `sign_out_everywhere`. The transaction hook runs after
the rows and revision change. On commit, the post-commit credential observer runs before the
`sessions.revoked_all` lifecycle notification. With a supplied `trx`, the result remains
provisional until the outer transaction commits. If revocation rejects, roll back the transaction.
Observer failures throw `E_ACCOUNT_KIT_POST_COMMIT` from the revocation call when it owns the
transaction, or from `TransactionManager.run` when you use its transaction. For a transaction
created directly by Lucid, enable `NODE_DEBUG=account-kit:transaction` to see a diagnostic
when a revocation observer fails. It names the error's `code` or class, never its message. Remaining
after-commit callbacks still run.

### Rows bound to a sign-in

Sign-in rows are deleted by `revoke`, `revokeOthers`, `revokeAllForUser`, `logout`, the token guard's `terminate`,
`prune`, credential changes (`revokeAll`, password and email change, restriction) and account
deletion. For application rows that must go with the sign-in, add a foreign key to
`account_sessions.id` (or the token table) with `ON DELETE CASCADE`; it covers every path.

For audit or outbox rows, `onSessionsRevokedTransaction(user, context, trx)` runs inside `revoke`
and `revokeOthers` after the rows are deleted. `context` holds `signInIds` (the ids `list`
reports), `userId` and the `operationId` the `sessions.revoked` event carries. Write through
`trx`; throwing rolls the revocation back. SQLite may retry it, so keep it database-only.

`revokeAll`, `revokeAllForUser` and other credential changes run `onCredentialsChangedTransaction`
without ids. If a cascade is not possible, sweep orphans there with an anti-join against the
sign-in table.

## Managed routes

With `managedRoutes.register`, add `sessionManagement` to `enabled`:

| Method   | Path                              | Success                |
| -------- | --------------------------------- | ---------------------- |
| `GET`    | `/account/sessions`               | `200 { sessions: [] }` |
| `DELETE` | `/account/sessions/:id`           | `204`                  |
| `POST`   | `/account/sessions/revoke-others` | `200 { count }`        |
| `POST`   | `/account/sessions/revoke-all`    | `204`                  |

- All four are `limited`: unclaimed accounts can use them.
- An unknown or foreign id returns `404` with code `E_ACCOUNT_KIT_SESSION_NOT_FOUND`.
- Revoking the caller's own sign-in, and signing out everywhere, also destroy the caller's
  AdonisJS session. This happens even when a lifecycle observer fails and the route answers
  `202 { committed: true }`. A session that cannot be destroyed is logged as
  `session_end_failed`; the revocation stands and the route answers as usual.
- `createManagedGuard` stores the sign-in handle in the session under `accountKitSession` and
  passes the label to `accessTokens.create` as the token `name`.

## How it works

<animated-recording data-animation="../assets/demos/devices.svg">
  <figure class="recording">
    <img src="../assets/demos/devices_still.svg" alt="" />
    <figcaption>
      <p>Listing signed-in devices, then signing out every other device</p>
    </figcaption>
  </figure>
</animated-recording>

### Sessions

At login the package generates a random handle. The guard keeps it in the server-side session;
the `account_sessions` table stores only its SHA-256 hash, with the label and timestamps. On every
protected request, `current` looks up the handle for the signed-in user. A missing, foreign or
expired handle is rejected as an invalid session. Once `current` accepts the credential, including
its credential revision and `authentication.canAccess` checks, it extends `last_seen_at` and
`expires_at` at most once every five minutes. A rejected credential does not refresh activity.

`authentication.requireActive` refuses an unclaimed account before refreshing its activity.
A valid sign-in can still use limited routes while the account awaits activation. An active
account with an unconfirmed sign-in address or a pending address change passes the activity check.

Revoking deletes the row. The browser that held it is rejected on its next request.

### Access tokens

The token strategy needs no extra table. `list` reads the AdonisJS `auth_access_tokens` table:
`label` is the token `name` and `lastSeenAt` is `last_used_at`. Revoking deletes the token row.

### Credential changes

Every credential change (password reset or change, email change, restriction change, social
unlink, sign out everywhere) deletes the account's `account_sessions` rows whenever
`authentication` is configured, even with the capability off. The table is therefore required in
every installation that uses `authentication`. The credential revision already signs out older
sessions; deleting the rows keeps the list accurate.

A self-service password change is the one exception. `changePassword({ ..., keepCurrent })` keeps
the caller's own sign-in: `keepCurrent.sessionHandle` keeps that `account_sessions` row and
`keepCurrent.tokenId` keeps that access token. Every other one is deleted. A handle or id that
matches nothing deletes them all. The call returns `{ revision }`, the new credential revision. A
session guard must store it where `establish` stored the first one, or the next request fails the
revision check, and should regenerate the session id so a copied cookie for the kept session stops
working. When a post-commit observer, commit listener, or password-change notice fails, the call
throws `E_ACCOUNT_KIT_POST_COMMIT` or `E_ACCOUNT_KIT_DELIVERY`; `passwordChangeRevision(error)` returns the committed
revision for either, so store that one. The managed session guard's `refresh(revision)` does both,
and the managed password-change route passes `keepCurrent` and calls it on success and failure
paths.

`updateProfile({ ..., keepCurrent })` takes the same option. A new address on an account that is
not yet active advances the revision, so an unconfirmed user can fix a mistyped address and
resend the link without signing in again. Read the new revision with
`authentication.inspectAccountAccess`; the managed profile route passes `keepCurrent` and
refreshes the session with the revision the correction committed. `updateProfile` returns after
sending the confirmation email, so a password reset that lands while it is sending advances the
revision again, and reading it then would keep a session the reset meant to end. Password reset, a confirmed email change, restriction, social unlink and
sign out everywhere still end every sign-in.

### Custom guard adapters

The session adapter's `establish(userId, revision, handle?)` receives a handle when the capability
is on and must make `current` return it as `sessionHandle`. The token adapter's
`establish(userId, abilities, expiresIn, options?)` receives `{ name }` when a label is given.

## Pruning

`account-kit:prune` (and `kit.maintenance.prune` / `kit.maintenance.pruneWithStatus`) deletes expired rows from `account_sessions` and reports them as `sessions`. When `authentication.strategy` is `'access_tokens'`, it also deletes expired access tokens of the configured `authentication.tokenType` from `authentication.tokenTable` and reports them as `accessTokens`.
