# Account Kit for AdonisJS

[![checks](https://github.com/Kevinjohn/oss-adonisjs-account-kit/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/Kevinjohn/oss-adonisjs-account-kit/actions/workflows/checks.yml)
[![coverage](https://codecov.io/gh/Kevinjohn/oss-adonisjs-account-kit/branch/main/graph/badge.svg)](https://app.codecov.io/gh/Kevinjohn/oss-adonisjs-account-kit)
[![Node.js 24.11.1+](https://img.shields.io/badge/node-%3E%3D24.11.1-339933)](package.json)
[![AdonisJS 7](https://img.shields.io/badge/AdonisJS-7-5a45ff)](https://adonisjs.com)

> Pre-release (`0.18.2`). Installed from GitHub releases; not published to npm.

Account lifecycle primitives for AdonisJS 7:

- Password reset
- Email verification
- Invitations
- Account settings
- Session revocation

AdonisJS gives you authentication guards and hashing, not the account flows around them. Hand-rolling
reset tokens, anti-enumeration responses, rate limits, credential-revision checks and transactional
session revocation is repetitive and easy to get subtly wrong. Account Kit owns those flows while
leaving your `User` model, routes, policies and frontend in your application.

![Signup creates an unverified account; verifying its email allows active-account login](docs/assets/demos/signup-verification_still.svg)

[Watch the interactive signup and verification recording](https://kevinjohn.github.io/oss-adonisjs-account-kit/guide/recordings#signup-and-email-verification).

## Why use it

- **You keep your app architecture.** Bring your own user table, controllers and UI (API, Hypermedia,
  Inertia), or use the optional guided setup to scaffold routes.
- **Security invariants are built in.** Single-use expiring tokens, uniform responses for known and
  unknown addresses, per-flow rate limits and automatic revocation of older sessions/tokens on
  password change.
- **Transactional by default.** State changes commit atomically; post-commit delivery failures raise
  `E_ACCOUNT_KIT_DELIVERY` / `E_ACCOUNT_KIT_POST_COMMIT` so callers can handle them without leaking
  account existence.
- **Opt-in capabilities.** Turn on only what you need: signup and email verification, invitations
  with roles, magic links, signed-in devices, account export/deletion, Google/GitHub sign-in and
  OpenAPI specs. See [all features](docs/guide/features.md).
- **ORM adapters.** Ships with Lucid by default, plus Drizzle, Prisma and plain SQL adapters.
- **Clear boundary.** Need two-factor authentication or passkeys? Use
  [AdonisJS Plus](https://plus.adonisjs.com).

## Install

Requires Node.js 24.11.1+, AdonisJS 7, Lucid 22 and `@adonisjs/limiter`. Install the GitHub release
archive. [0.18.2 release notes](https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/tag/v0.18.2)

```sh
node ace add @adonisjs/limiter
pnpm add https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/download/v0.18.2/kevinjohn-adonisjs-account-kit-0.18.2.tgz
```

Choose one path before configuring Account Kit or running its migrations.

- **Guided setup** generates the integration files and can mount selected managed routes. Follow
  the [guided setup guide](docs/guide/setup.md) now, while the Account Kit config and migrations
  are still absent.
- **Application-owned integration** uses the package service from routes you own. Start with
  [Configure manually](#configure-manually), then wire the routes and policies in your app.

### Configure manually

```sh
node ace configure @kevinjohn/adonisjs-account-kit
node ace migration:run
node ace account-kit:doctor
```

`configure` writes `config/account_kit.ts`, publishes migrations, registers the provider and Ace
commands in `adonisrc.ts`, and adds `APP_URL` and `ACCOUNT_KIT_FRONTEND_URL` to `start/env.ts`.
If you build the provider list dynamically, follow
[dynamic providers](docs/guide/application-owned-integration.md#dynamic-providers) before
running the migrations.

## Configuration

### Signup and email verification flows

Account Kit supports three signup and email verification patterns, controlled by
`emailVerification.completionMode` (default `'set-password'`) in `config/account_kit.ts` and
whether `registration.register` collects a password up front:

| Flow                 | Config                                       | Signup step                                                                                   | Verification step                                                           | Session behaviour                                                                      | When to choose                                                                                                                         |
| -------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Email-first**      | `completionMode: 'set-password'` _(default)_ | `registration.register({ email, registrationData })` — no password, no session                | `emailVerification.complete({ token, password })` — user sets password once | No pre-verification session; user signs in after verifying                             | **Recommended for new interactive apps** wanting full pre-registration hijacking defence without asking for a password twice           |
| **Classic SaaS**     | `completionMode: 'confirm-only'`             | `registration.register({ email, password, registrationData })` + sign in to a limited session | `emailVerification.complete({ token })` — no password                       | Keeps the current session active; next request passes `requireActive` / `active: true` | Classic SaaS apps with password-up-front signup and immediate limited-session onboarding                                               |
| **Strict pre-claim** | `completionMode: 'set-password'` _(default)_ | `registration.register({ email, password, registrationData })` (optional limited session)     | `emailVerification.complete({ token, password })` — fresh password          | Overwrites the registration password and revokes all existing sessions/tokens          | Headless/API-first or third-party-initiated registration where mailbox claim must forcibly rotate credentials and evict prior sessions |

Switch to **Classic SaaS** (`confirm-only`) with one line in `config/account_kit.ts`:

```ts
emailVerification: {
  completionMode: 'confirm-only',
},
```

See [Choosing a signup and verification flow](docs/guide/registration.md#choosing-a-signup-and-verification-flow)
for step-by-step code examples and pre-registration hijacking guidance.

## Usage

### Middleware

Build one instance of `ManagedAccountMiddleware` in an application middleware file and register it
as named middleware in `start/kernel.ts` (for example `accountKitAccess`). Setup generates this
file as `app/middleware/account_kit_access_middleware.ts`:

```ts
import type { HttpContext } from '@adonisjs/core/http'
import app from '@adonisjs/core/services/app'
import { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import ManagedAccountMiddleware from '@kevinjohn/adonisjs-account-kit/middleware/managed_account'
import { accountKitGuard } from '#services/account_kit_guard'

const checkAccess = new ManagedAccountMiddleware({
  kit: () => app.container.make(AccountKit),
  guard: accountKitGuard,
  active: true,
})

export default class AccountKitAccessMiddleware {
  handle(ctx: HttpContext, next: () => Promise<unknown>): Promise<unknown> {
    return checkAccess.handle(ctx, next)
  }
}
```

With `accountKitSessionGuard`, `StaleBrowserSessionMiddleware` ends a browser session whose sign-in
Account Kit no longer accepts. It is opt-in: add it to `router.use` in `start/kernel.ts`, after
`initialize_auth_middleware`:

```ts
router.use([
  () => import('@adonisjs/session/session_middleware'),
  () => import('@adonisjs/auth/initialize_auth_middleware'),
  () => import('@kevinjohn/adonisjs-account-kit/middleware/stale_browser_session'),
])
```

### Quick example

Requesting a password reset from a controller while preserving anti-enumeration behaviour:

```ts
import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import {
  AccountKit,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_POST_COMMIT,
} from '@kevinjohn/adonisjs-account-kit'

export default class PasswordResetsController {
  async request({ request, response, logger }: HttpContext) {
    const kit = await app.container.make(AccountKit)
    try {
      await kit.passwordReset.request({
        email: request.input('email'),
        clientKey: request.ip(),
      })
    } catch (error) {
      if (!(error instanceof E_ACCOUNT_KIT_DELIVERY || error instanceof E_ACCOUNT_KIT_POST_COMMIT))
        throw error
      logger.error({ code: error.code }, 'password reset follow-up failed')
    }

    return response.accepted({ message: 'If the account exists, instructions will be sent.' })
  }
}
```

Use `accountKitSessionGuard` (`@kevinjohn/adonisjs-account-kit/auth`) in `config/auth.ts` for
session auth with Japa `loginAs(user)`. Package exceptions are exported under `errors` with stable
`E_*` codes and HTTP statuses; see the [error reference](docs/reference/errors.md).

### Registering callbacks from a provider

To avoid importing application services from `config/account_kit.ts`, register callbacks such as
`users`, `authorize` or `onInvitationAccepted` from an application provider's `boot()` via
`AccountKitCallbackConfiguration` (listed before
`@kevinjohn/adonisjs-account-kit/account_kit_provider` in `adonisrc.ts`). Resolve application
services inside the callbacks rather than the factory body so container resolution cannot cycle. See
the [provider callback guide](docs/guide/usage.md#registering-callbacks-from-a-provider) for the
full pattern.

## Ecosystem

Account Kit is the base for a small set of focused companion packages. Add only the ones your app
needs:

| Package                                                                                                | What it adds                                                                      |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| [Account Admission](https://github.com/Kevinjohn/oss-adonisjs-account-admission)                       | Gate access by email domain allowlist, invitation evidence, or an approval queue  |
| [Access Control](https://github.com/Kevinjohn/oss-adonisjs-access-control)                             | Team memberships, a ranked role matrix and generated Bouncer abilities            |
| [Confirm Action with Password](https://github.com/Kevinjohn/oss-adonisjs-confirm-action-with-password) | Step-up password confirmation bound to one operation, scope and request payload   |
| [Masquerade](https://github.com/Kevinjohn/oss-adonisjs-masquerade)                                     | Time-bounded support impersonation without logging in as the target account       |
| [Audit Log](https://github.com/Kevinjohn/oss-adonisjs-audit-log)                                       | Transactional security and domain audit logging with zero-coupling suite adapters |
| [Starter Examples](https://github.com/Kevinjohn/oss-adonisjs-starter-examples)                         | Four runnable AdonisJS 7 apps (API, Hypermedia, React, Vue) and a shared cookbook |

## Where to go next

- **Searchable docs**: [kevinjohn.github.io/oss-adonisjs-account-kit](https://kevinjohn.github.io/oss-adonisjs-account-kit/) ([getting started](docs/guide/getting-started.md), [setup](docs/guide/setup.md), [security model](docs/guide/security.md), [recipes](docs/recipes/index.md), [API reference](https://kevinjohn.github.io/oss-adonisjs-account-kit/reference/api/)).
- **User stories**: [user-stories/README.md](user-stories/README.md) — source-reviewed journeys,
  edge cases and Mermaid sequence diagrams.
- **Coding agents**: [README-AGENTS.md](README-AGENTS.md) — package invariants, contracts and source
  map.
- **Project files**: [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](.github/CONTRIBUTING.md),
  [SECURITY.md](.github/SECURITY.md).

## Tested against

CI tests Node.js 24 and AdonisJS 7 (locked, minimum and latest peer versions) against SQLite and
PostgreSQL 16 (MySQL 8.4 experimental).

## License

[MIT](LICENSE.md)
