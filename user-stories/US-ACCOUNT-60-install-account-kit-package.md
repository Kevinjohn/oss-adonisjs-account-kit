# US-ACCOUNT-60 — Install the Account Kit package

As an application operator, I want to run the package's configure step so that a new AdonisJS application gets the Account Kit config, migrations, provider and commands without hand-writing them.

**Status:** Operator
**Access:** Requires shell access to the application. Existing generated config and migration files are kept; codemods update application registration and environment declarations. The operator still runs the migrations in the [schema installation journey](US-ACCOUNT-76-apply-account-migrations.md) and reviews the generated config.
**Entry:** Install `@adonisjs/limiter` and add the current Account Kit GitHub release archive with `pnpm`. Then run `node ace configure @kevinjohn/adonisjs-account-kit [--users-table] [--user-id-type] [--provider-registered] [--migration-directory=path]` for application-owned integration. [US-ACCOUNT-31](US-ACCOUNT-31-configure-account-kit.md) covers guided setup.
**Documentation:** [Install the release archive](../README.md#install), [Getting started](../docs/guide/getting-started.md#1-install), [Custom schema](../docs/guide/custom-schema.md)
**Source:** [`configure.ts`](../configure.ts), exported as `configure` from [`index.ts`](../index.ts)
**Coverage:** [`tests/configure.spec.ts`](../tests/configure.spec.ts), [`tests/configure_contract.spec.ts`](../tests/configure_contract.spec.ts)

## Acceptance criteria

- Use Node.js 24.11.1+ and an AdonisJS 7 application with Lucid. Follow the root install instructions for the GitHub archive, then choose guided setup or application-owned integration.

| Field                   | Control      | Required/default/conditions                                                                                                                                                                        |
| ----------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--users-table`         | String flag  | Optional; defaults to `users`. Must be a plain SQL identifier, otherwise the step stops with exit code 1 before any write.                                                                         |
| `--user-id-type`        | String flag  | Optional; defaults to `integer`. Allowed values are `integer`, `string` and `uuid`; they set the user-keyed column types in the generated migrations. Anything else stops with exit code 1.        |
| `--migration-directory` | String flag  | Optional application-relative path for a dynamic or multi-path Lucid migration configuration; pass it on every run when required.                                                                  |
| `--provider-registered` | Boolean flag | Optional. Only for an `adonisrc.ts` whose `providers` list cannot be inspected statically: it states that Account Kit is already registered exactly once, and the provider list is left unchanged. |

- The step writes `config/account_kit.ts`, generates the package migrations (skipping any whose migration file already exists, with a `Skipped` message), adds the `account_kit_provider` provider unless it is already registered, adds the package `commands` entry, registers early `accountKitProofHeaders` server middleware before body parser and Shield, and declares `APP_URL` and `ACCOUNT_KIT_FRONTEND_URL` in `start/env.ts`.
- Existing generated config and migration files are kept. Configure still updates registration in `adonisrc.ts`. A static `commands` array that already calls the package’s [`defineCommands`](US-ACCOUNT-66-select-account-kit-commands.md) retains that loader, including when its import has an alias.
- An `adonisrc.ts` whose `defineConfig` call, config properties or syntax cannot be inspected (not a static object literal, computed properties, spreads that do not expose `providers` and `commands`, TypeScript syntax errors) stops with exit code 1 before any write, whatever the flags. A shape it cannot inspect logs restructuring guidance; a syntax error or an unloadable `adonisrc.ts` logs only `Unable to inspect adonisrc.ts: <reason>.` A `providers` list that cannot be inspected stops with exit code 1 and guidance unless `--provider-registered` is given.

- Configure uses the [shared migration destination and ordering rules](../docs/guide/setup.md#reconfigure-saved-choices). It reports an unsafe destination or migration order before writing any files.
- Later codemod failures can leave earlier files or registrations written. Inspect the application and correct the cause before rerunning.

## User flow

```mermaid
flowchart TD
    I["Operator installs the limiter and the Account Kit release archive"] --> J{"Which integration path?"}
    J -->|Guided setup| K["Continue with account-kit:setup (US-ACCOUNT-31)"]
    J -->|Application-owned| A["Run configure with optional flags"]
    A --> B{"Are the flags valid?"}
    B -->|No| C["See the error; nothing is written"]
    B -->|Yes| D{"Can adonisrc.ts be inspected?"}
    D -->|No| E["See the inspection error (restructuring guidance for an unsupported shape), fix adonisrc.ts, then rerun; nothing is written"]
    D -->|Yes| P{"Providers list inspectable, or --provider-registered given?"}
    P -->|No| E
    P -->|Yes| M{"Migration path and prerequisites reconciled?"}
    M -->|No| E2["Report migration path/order error before writes"]
    M -->|Yes| F["Keep generated config and migrations if present; update provider, commands, early proof-header middleware and env declarations"]
    F -->|Later codemod failure| X["Inspect earlier writes and correct the cause before rerunning"]
    F --> G["Operator runs the migrations and edits the generated config"]
```

## Code flow

Scope: the exported `configure` function and its Assembler codemods. The host owns running migrations and editing the generated config.

```mermaid
flowchart TD
    A["configure(command)"] --> B["buildMigrationTemplateData validates users-table and user-id-type"]
    B --> C{"Flags valid?"}
    C -->|No| D["Log error and set exitCode 1"]
    C -->|Yes| E["hasRegisteredProvider inspects adonisrc.ts"]
    E --> F{"Config inspectable, and providers inspectable or provider-registered given?"}
    F -->|No| G["Log the inspection error (with restructuring guidance for an unsupported shape) and set exitCode 1"]
    F -->|Yes| M{"inspectMigrationDirectory and orderMigrations succeed?"}
    M -->|No| D
    M -->|Yes| H["makeUsingStub writes config and migrations; existing files are kept"]
    H --> I["updateRcFile adds provider if absent and keeps a detected default or defineCommands loader"]
    I --> P["registerMiddleware adds early accountKitProofHeaders server middleware"]
    P --> J["defineEnvValidations declares APP_URL and ACCOUNT_KIT_FRONTEND_URL"]
    H -->|Later failure| X["Propagate error; earlier writes may remain"]
    I -->|Failure| X
    P -->|Failure| X
    J -->|Failure| X
```

**Code references:** [`configure`](../configure.ts), [command loader inspection](../src/setup/commands_inspection.ts), [`buildMigrationTemplateData`](../src/setup/migration_definitions.ts), [`providers inspection`](../src/setup/providers_inspection.ts), [command registration inspection](../src/setup/commands_inspection.ts), [migration directory](../src/setup/migration_paths.ts), [migration ordering](../src/setup/migration_order.ts), [`config stub`](../stubs/config/account_kit.stub), [`tests/configure.spec.ts`](../tests/configure.spec.ts)
