# Managed endpoints

`managedRoutes.register` (the `account_kit.managed_routes` container service) mounts these JSON routes under the
`prefix` you choose, for example `/api/v1`. Only the capabilities in its `enabled` list are
mounted, and `except` removes individual endpoints by name. Setup and guard requirements are in
[managed HTTP](../guide/managed-http.md).

The [core API walkthrough](../guide/core-api.md) uses application-owned `/api/v1` routes, so
its `auth/request-password-reset` and `account/password` paths are chosen by that application rather
than by this managed route table.

Access levels:

- **public**: no credential required. Proof routes take `{ token }` in the JSON request body (never in the URL path or query string).
- **limited**: signed in with the configured guard. Accounts that have not verified their email are
  allowed, so they can fix a mistyped address or resend the link.
- **active**: signed in and verified. Set `verificationRequired: false` to allow unverified
  accounts here too.

`auth/csrf` is mounted for the `session` strategy whenever any capability is enabled.

Request and response schemas for the routes you mounted are in the generated
[OpenAPI document](openapi.md).

## `registration`

| Method | Path           | Name          | Access |
| ------ | -------------- | ------------- | ------ |
| `POST` | `/auth/signup` | `auth.signup` | public |

## `authentication`

| Method | Path               | Name                        | Access  |
| ------ | ------------------ | --------------------------- | ------- |
| `GET`  | `/auth/csrf`       | `auth.csrf`                 | public  |
| `POST` | `/auth/login`      | `auth.login`                | public  |
| `POST` | `/account/logout`  | `account.credential.revoke` | limited |
| `GET`  | `/account/profile` | `account.profile.show`      | limited |

## `sessionManagement`

| Method   | Path                              | Name                            | Access  |
| -------- | --------------------------------- | ------------------------------- | ------- |
| `GET`    | `/account/sessions`               | `account.sessions.list`         | limited |
| `DELETE` | `/account/sessions/:id`           | `account.sessions.revoke`       | limited |
| `POST`   | `/account/sessions/revoke-others` | `account.sessions.revokeOthers` | limited |
| `POST`   | `/account/sessions/revoke-all`    | `account.sessions.revokeAll`    | limited |

See [signed-in devices](../guide/signed-in-devices.md) for responses.

## `passwordReset`

| Method | Path                            | Name                          | Access |
| ------ | ------------------------------- | ----------------------------- | ------ |
| `POST` | `/auth/password-reset`          | `auth.passwordReset.request`  | public |
| `POST` | `/auth/password-reset/inspect`  | `auth.passwordReset.inspect`  | public |
| `POST` | `/auth/password-reset/complete` | `auth.passwordReset.complete` | public |

## `magicLinkLogin`

| Method | Path                        | Name                      | Access |
| ------ | --------------------------- | ------------------------- | ------ |
| `POST` | `/auth/magic-link`          | `auth.magicLink.request`  | public |
| `POST` | `/auth/magic-link/inspect`  | `auth.magicLink.inspect`  | public |
| `POST` | `/auth/magic-link/complete` | `auth.magicLink.complete` | public |

See [magic-link sign-in](../guide/magic-link.md) for bodies and verifier handling.

## `emailVerification`

| Method | Path                                | Name                              | Access  |
| ------ | ----------------------------------- | --------------------------------- | ------- |
| `POST` | `/auth/email-verification/inspect`  | `auth.emailVerification.inspect`  | public  |
| `POST` | `/auth/email-verification/complete` | `auth.emailVerification.complete` | public  |
| `POST` | `/account/email-verification/send`  | `account.emailVerification.send`  | limited |

## `invitations`

| Method   | Path                              | Name                        | Access |
| -------- | --------------------------------- | --------------------------- | ------ |
| `POST`   | `/auth/invitations/inspect`       | `auth.invitation.inspect`   | public |
| `POST`   | `/auth/invitations/accept`        | `auth.invitation.accept`    | public |
| `POST`   | `/account/invitations`            | `account.invitation.send`   | active |
| `GET`    | `/account/invitations`            | `account.invitation.list`   | active |
| `POST`   | `/account/invitations/:id/resend` | `account.invitation.resend` | active |
| `DELETE` | `/account/invitations/:id`        | `account.invitation.revoke` | active |

## `emailPasswordManagement`

| Method  | Path                          | Name                        | Access  |
| ------- | ----------------------------- | --------------------------- | ------- |
| `POST`  | `/auth/email-change/inspect`  | `auth.emailChange.inspect`  | public  |
| `POST`  | `/auth/email-change/complete` | `auth.emailChange.complete` | public  |
| `PATCH` | `/account/profile`            | `account.profile.update`    | limited |
| `POST`  | `/account/password`           | `account.password.change`   | active  |

## `dataExport` and `accountDeletion`

| Method   | Path              | Name                  | Access  |
| -------- | ----------------- | --------------------- | ------- |
| `POST`   | `/account/export` | `account.data.export` | limited |
| `DELETE` | `/account`        | `account.delete`      | limited |

See [account export and deletion](../guide/account-data.md) for bodies and responses.

## `socialAuthentication`

`auth.oauth.complete` and `auth.oauth.token` are mounted only for the `access_tokens` strategy.

| Method   | Path                                 | Name                              | Access  |
| -------- | ------------------------------------ | --------------------------------- | ------- |
| `POST`   | `/auth/oauth/:provider/redirect`     | `auth.oauth.redirect`             | public  |
| `GET`    | `/auth/oauth/:provider/callback`     | `auth.oauth.callback`             | public  |
| `POST`   | `/auth/oauth/:provider/callback`     | `auth.oauth.complete`             | public  |
| `POST`   | `/auth/oauth/registration`           | `auth.oauth.registration`         | public  |
| `POST`   | `/auth/oauth/:provider/confirmation` | `auth.oauth.confirmation`         | public  |
| `POST`   | `/auth/oauth/token`                  | `auth.oauth.token`                | public  |
| `GET`    | `/auth/methods`                      | `auth.methods`                    | public  |
| `POST`   | `/account/social-proof/password`     | `account.socialProof.password`    | limited |
| `GET`    | `/account/social-identities`         | `account.socialIdentities.list`   | limited |
| `DELETE` | `/account/social-identities/:id`     | `account.socialIdentities.unlink` | limited |
