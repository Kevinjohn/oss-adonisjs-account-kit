# US-ACCOUNT-76 — Apply Account Kit database migrations

As an application operator, I want to apply the generated migrations in the database Lucid uses so that account operations have the required tables and columns before I enable them.

**Status:** Operator
**Access:** Requires the application's existing users migration, the correct Lucid connection and generated migrations for the selected table and ID type.
**Entry:** Review the output from [package configure](US-ACCOUNT-60-install-account-kit-package.md) or [guided setup](US-ACCOUNT-31-configure-account-kit.md), then run `node ace migration:run` in the host.
**Documentation:** [Run the migrations](../docs/guide/getting-started.md#2-run-the-migrations), [migration placement and ordering](../docs/guide/setup.md#reconfigure-saved-choices), [existing accounts](../docs/guide/identity-creation.md)
**Source:** [Migration definitions](../src/setup/migration_definitions.ts), [migration directory inspection](../src/setup/migration_paths.ts), [ordering](../src/setup/migration_order.ts), [users migration stub](../stubs/make/migration/add_account_columns_to_users.stub)
**Coverage:** [Migration tests](../tests/migrations.spec.ts), [setup migration tests](../tests/setup_migrations.spec.ts)

## Acceptance criteria

- Check that the host's users migration runs before Account Kit's user migration and that the generated files use the selected connection and user key type. Follow the [shared migration placement rules](../docs/guide/setup.md#reconfigure-saved-choices) if Lucid uses a dynamic or multi-path configuration. Existing migration files and applied history are kept.
- Apply with Lucid. Account Kit extends the host users table and creates its package tables according to the generated inventory. The user migration adds account columns and permits a nullable password. Existing rows get a null `email_verified_at`; decide how to represent their verified or inactive state and normalise/deduplicate existing addresses before enabling the flows.
- If generation or Lucid reports an error, keep dependent routes off and reconcile the reported destination, prerequisites or database state. After applying, use [doctor](US-ACCOUNT-32-diagnose-account-kit.md) to check package tables and configuration before exercising the app.

## User flow

```mermaid
flowchart TD
  A["Review the host users migration and the generated Account Kit migrations"] --> B{"Correct target and prerequisite order?"}
  B -->|No| C["Reconcile the migration configuration before proceeding"]
  B -->|Yes| D["Run the host application's migrations"]
  D -->|Failure| E["Inspect the failed migration and resulting database state"]
  D -->|Success| F["Review legacy account state and run the installation checks"]
```

## Code flow

```mermaid
flowchart TD
  A["configure or guided setup resolves the destination with inspectMigrationDirectory"] --> B["orderMigrations places package migrations after existing files and checks dependencies"]
  B -->|Conflict| X["Report destination or ordering conflict"]
  B -->|Configure hook| C["configure skips named existing migrations and writes missing files with makeUsingStub"]
  B -->|Guided setup| C2["planParsedSetup renders with createMigrationRenderer and checks existing paths; applySetup publishes compatible files"]
  C2 -->|Conflict or publication failure| X2["Inspect setup diagnostics and any reported writes"]
  C --> D["Operator invokes the host's Lucid migration:run"]
  C2 -->|Ready| D
  D --> E["Lucid runs host users migration before the generated users and package table schemas"]
  E -->|Failure| F["Lucid reports failure; operator reconciles database state"]
  E -->|Success| G["Hand off to account-kit:doctor and host workflow verification"]
```

**Code references:** [configure hook](../configure.ts), [migration planning](../src/setup/migration_paths.ts), [order](../src/setup/migration_order.ts), [guided migration plan](../src/setup/plan.ts), [guided migration source](../src/setup/migration_source.ts), [guided apply](../src/setup/apply.ts), [package stubs](../stubs/make/migration/), [Lucid handoff](../docs/guide/getting-started.md#2-run-the-migrations), [doctor](US-ACCOUNT-32-diagnose-account-kit.md#code-flow)
