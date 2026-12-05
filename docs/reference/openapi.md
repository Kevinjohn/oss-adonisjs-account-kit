# OpenAPI document

Applications that register the [managed JSON backend](../guide/managed-http.md) can generate an OpenAPI 3.1
document for exactly the routes they mounted. Use it for client generators, API reference pages
and contract tests.

## Configuration

Nothing extra is needed for the default routes. When the application replaces a validator or the
account representation, pass the matching schemas to `managedRoutes.register`:

```ts
const managedRoutes = await app.container.make('account_kit.managed_routes')

managedRoutes.register(router, {
  prefix: '/api/v1',
  kit: () => app.container.make(AccountKit),
  guard: selectedExistingGuard,
  enabled: ['authentication', 'registration', 'emailPasswordManagement'],
  extensions: {
    registration: { validate: (context) => context.request.validateUsing(signupValidator) },
    representAccount: (account) => ({ id: account.id, email: account.email, plan: 'free' }),
  },
  openapi: {
    accountSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        email: { type: 'string' },
        plan: { type: 'string' },
      },
      required: ['id', 'email', 'plan'],
    },
    requestBodies: {
      'auth.signup': {
        type: 'object',
        properties: { email: { type: 'string' }, password: { type: 'string' } },
        required: ['email', 'password'],
      },
    },
  },
})
```

- `accountSchema` is required when `extensions.representAccount` is set and a mounted route's
  generated contract uses the account representation.
- `requestBodies` is required for each mounted endpoint whose validator is replaced:
  `auth.signup` (`extensions.registration.validate`), `auth.invitation.accept`
  (`extensions.invitationAcceptance.validate`) and `account.profile.update`
  (`extensions.profile.validate`).
- Generation stops with an error naming the missing schema. A replaced validator on a route that
  is not mounted needs no schema.

## Generating the document

From the command line:

```sh
node ace account-kit:openapi --output=openapi.json
```

| Flag            | Default                                                         |
| --------------- | --------------------------------------------------------------- |
| `--output`      | Print to stdout. A relative path is resolved from the app root. |
| `--title`       | `name` in the application's `package.json`                      |
| `--api-version` | `version` in the application's `package.json`                   |

The command boots the app, commits the router (which also runs the managed route collision
checks), and reads what `managedRoutes.register` recorded. It takes the session cookie name from
`session.cookieName` and the email verification completion mode from `account_kit.emailVerification.completionMode`. Without a host manifest, the default title is `Account API` and the default
version is `0.0.0`. The command exits with code 1 and reports the failure on stderr if the router
cannot commit, no managed routes are registered, the host manifest is unreadable or malformed,
or the output file cannot be written.

From code, after the routes are registered:

```ts
import { configProvider } from '@adonisjs/core'
import app from '@adonisjs/core/services/app'
import router from '@adonisjs/core/services/router'
import { generateManagedOpenApi } from '@kevinjohn/adonisjs-account-kit/http'

const managedRoutes = await app.container.make('account_kit.managed_routes')
const document = generateManagedOpenApi({
  registration: managedRoutes.registration(router)!,
  info: { title: 'Accounts API', version: '1.0.0' },
  sessionCookieName: 'adonis-session',
  config: await configProvider.resolve(app, app.config.get('account_kit')),
})
```

`accountSchema` and `requestBodies` passed here override those given to `managedRoutes.register`.
`config` is the resolved Account Kit config. With `emailVerification.completionMode: 'confirm-only'`,
`auth.emailVerification.complete` requires only `{ token }` in its JSON request body and omits the
password fields, password policy note and `503` password-screening response.
The `emailVerificationCompletionMode` option is deprecated: without `config` it still selects the
mode, and generation throws when it differs from `config`.

## How it works

### Only mounted routes are documented

The document lists the routes `managedRoutes.register` mounted, using the same prefix, capabilities,
`except` list and guard strategy. Session documents include `auth.csrf` for a non-empty capability
selection unless explicitly excluded. Access-token documents can include `auth.oauth.complete`
and `auth.oauth.token` when social authentication is selected and those endpoints are mounted.
Each `operationId` is the endpoint name (for example `auth.passwordReset.complete`), and each
operation is tagged with its capability.

### Responses

- Login and default signup include `token` only for access-token guards.
- With [private signup enabled](../guide/registration.md#keep-account-existence-private-on-managed-signup),
  signup success is documented as 202 `{ message }` with `Cache-Control: no-store`. The
  response covers eligible new and duplicate signups, including after a reported committed follow-up failure.
- Other writes and the GET social callback document `202 { committed: true }` for a failed
  notification or hook after commit. `auth.passwordReset.request` also documents its normal acknowledgement.
- Errors are documented as `application/json` and `application/vnd.api+json` (selected by
  `Accept`), with `Vary: Accept`. 429 includes `Retry-After`.
- 422 is either a package error or a validation body
  (`{ errors: [{ field, rule, message }] }`), which is also used for the password policy and for a
  duplicate signup email in default mode.
- Proof routes document `Cache-Control: no-store` and `Referrer-Policy: no-referrer`;
  `auth.csrf` documents `Cache-Control: no-store`.

### Accounts

Without an application representation, every account body is `SafeAccount`
(`id`, `email`, `unverifiedEmail`, `hasPassword`, `active`). With `accountSchema`:

- `account.profile.show` returns `Account` (the application schema).
- Endpoints that issue a credential or change the account return `IssuedAccount`, which is
  `anyOf [Account, SafeAccount]`. If the representation fails after the change committed, the
  handler falls back to the safe fields rather than lose the result.
- Social flow bodies (`SocialFlowResult` and `auth.oauth.token`) use `IssuedAccount` too. A
  document that mounts only social routes also needs `accountSchema` when `representAccount` is set.

### Security

- Session guards: a cookie scheme (`sessionCookie`) and an `X-CSRF-TOKEN` header scheme
  (`csrfToken`). Every unsafe method requires both, including public ones such as login, because
  Shield checks the token against the session. `GET auth/csrf` needs neither.
- Access-token guards: an HTTP bearer scheme. `auth.oauth.redirect` and `auth.oauth.complete` are
  optionally authenticated: `link` and `reauth` need a token, `login` does not. Access-token
  clients must send `clientChallenge` to `auth.oauth.redirect` and `auth.oauth.confirmation`.

### What the schemas do not check

The request schemas describe the HTTP contract. Some checks need server context, including
password confirmation and the configured password policy. Enumerated values such as `purpose`
can be narrower in the OpenAPI schema than in VineJS because the handler also checks them.

## Tests

- `tests/managed_openapi.spec.ts` validates both documents against the official OpenAPI 3.1
  schema and compiles every embedded schema.
- `tests/managed_openapi_conformance.spec.ts` runs the managed handlers and validates their
  bodies against the generated responses.
- `tests/managed_openapi_validator_agreement.spec.ts` checks shared validation and the cases
  where a handler enforces a narrower contract than its VineJS validator alone.
- `tests/managed_openapi_snapshot.spec.ts` compares the generator with the committed documents in
  `tests/fixtures/openapi/`. After a deliberate change, run `pnpm build` and
  `node --import=@poppinss/ts-exec bin/openapi_snapshot.ts`, then review the diff.
