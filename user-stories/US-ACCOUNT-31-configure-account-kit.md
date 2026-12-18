# US-ACCOUNT-31 — Preview and apply Account Kit setup

As an application operator, I want to configure package integration from reviewed setup choices so that I can generate a consistent starting point without overwriting owner files.

**Status:** Operator
**Access:** Existing conflicts block apply. If login-method retirement is proposed, its impact inventory must be available, no affected account may remain, and the operator must acknowledge the configured maintenance window with `--retirement-maintenance-window`. The host still owns guard, policies, route activation and migration execution.
**Entry:** Run `account-kit:setup` interactively or `--input`; preview by default, then `--apply` or `--check`.
**Documentation:** [setup.md](../docs/guide/setup.md)
**Source:** [`commands/setup.ts`](../commands/setup.ts), [choice normalisation](../src/setup/changes.ts), [managed file plan](../src/setup/plan_managed_files.ts), [session integration plan](../src/setup/plan_session_config.ts), [ownership markers](../src/setup/owned_file_marker.ts), [managed session wrapper](../src/setup/session_config.ts)
**Coverage:** [`tests/setup_command.spec.ts`](../tests/setup_command.spec.ts)

## Acceptance criteria

- **Inputs and result:** `account-kit:setup` accepts the interactive prompts or the same JSON keys with `--input`; defaults, exact prompt labels, options and conditional questions are listed in the [setup choices reference](../docs/reference/setup-choices.md#interactive-interview). No flag previews by default, `--apply` writes a conflict-free plan, `--check` inspects saved choices, and `--production` adds deployment checks. Use `--check` without `--input` or `--apply`. It writes selected integration files only; migration execution, guard policy and active route cutover remain operator-controlled.
- Setup reads the selected guard from `config/auth.ts`: `sessionGuard`, `accountKitSessionGuard` or `tokensGuard`, inline or bound to a top-level `const`. It can also recognise a local provider declared as a top-level `const`. An unsupported guard or mismatched strategy, local provider model or access-token provider is a blocking diagnostic. A user provider imported from another module is an action diagnostic to verify its model (and, for tokens, the `accessTokens` provider) by hand.
- Removing an existing password, magic-link or social login method is blocked when the impact inventory is unavailable or any account would lose its last usable method. With zero affected accounts, apply still requires `--retirement-maintenance-window` to acknowledge a host-operated maintenance window. The flag does not lock credentials or prevent concurrent changes; the operator must enforce the window.

- Setup uses the [shared migration destination and ordering rules](../docs/guide/setup.md#reconfigure-saved-choices). Destination errors are blocking diagnostics. The host supplies the generated configuration’s callbacks, either inline or through the [provider callback registry](US-ACCOUNT-65-register-provider-callbacks.md).

- Repeat `--env=NAME=value` to supply explicit environment overrides; names must be valid and unique. Setup does not use ambient shell values for this inspection. Use `--env=NODE_ENV=production` to select production-mode dotenv files; `--production` adds deployment checks but does not select the dotenv mode. An explicit override takes precedence over files. Dotenv lookup then checks the mode-specific local file, the generic local file outside test/testing, the mode-specific file, and finally the base file. See [selected environment resolution](../src/setup/selected_environment_values.ts).
- Fresh choices enable common-password and account-email screening and set `policy.emailVerificationCompletionMode` to `set-password`. JSON choices can set either screening flag or choose `set-password` / `confirm-only` for verification completion (`confirm-only` requires `emailVerification` in `features`), and older saved choices can omit them without breaking `--check` or no-op interactive reconfiguration. Generated managed routes exclude `auth.signup` when registration availability is `application`. See [setup policy settings](../docs/reference/setup-choices.md).
- From v0.14.0, fresh interactive access-token choices start with a `1h` lifetime and no abilities. Prompts are seeded from saved token choices when present. Setup requires a positive lifetime and writes it and the chosen ability list to the generated config. See [token setup choices](../docs/reference/setup-choices.md#features-user-and-authentication) and the [release note on token defaults](../docs/guide/authentication.md#token-guard-requirements).
- Setup no longer prompts for `policy.unverifiedActions`. Version 1 input and saved choices retain the field for Account Kit 0.16 compatibility: setup accepts any valid subset and normalises changed or new saved choices to all three actions. Unchanged saved choices keep their original bytes and are not rewritten.
- Setup-owned TypeScript files and `.env.account-kit.example` carry a digest marker for their path and generated body; the managed integration in `config/session.ts` carries its own marked block. Setup can update unchanged marked content across template changes. A marker mismatch is treated as an owner edit; setup does not overwrite it. Edited managed-session blocks and other edited generated files block reconciliation. For customised `config/account_kit.ts`, environment examples or migrations, unchanged saved choices keep the file and report an action diagnostic; changed choices require conflict resolution. Exact unmarked output from earlier generated files, including v0.16 session wrappers, is recognised and receives a marker when updated.
- The generated managed-session check recognises `prod` and `production` case-insensitively when preventing the memory store in production. It can recognise the earlier unmarked v0.16 wrapper form and migrate it to the marked form on update. See [setup ownership and recovery](../docs/guide/how-setup-works.md).
- Apply can write the active managed mount when the reviewed choices confirm `authentication.applicationRouteRevocation`. Follow [US-ACCOUNT-76](US-ACCOUNT-76-apply-account-migrations.md) for migrations and [US-ACCOUNT-73](US-ACCOUNT-73-activate-guided-managed-routes.md) for the revocation check and activation. For a pending record after interruption, see [US-ACCOUNT-77](US-ACCOUNT-77-resume-interrupted-setup.md).

## User flow

```mermaid
flowchart TD
 A0["Operator runs the setup command"] -->|Check saved choices| C0{"Are saved choices available?"}
 C0 -->|No| D0["Run setup first"]
 C0 -->|Yes| F0["Inspect the validity report without writing"]
 A0 -->|Preview or apply| A["Review fresh defaults or supply choices"]
 A --> B["Review preview and reported conflicts"]
 B --> C{"Does plan contain conflicts?"}
 C -->|Yes| D["Correct choices or owner-file conflicts; apply writes nothing"]
 C -->|No| R{"Setup diagnostics and any login-retirement checks accepted?"}
 R -->|No| H["Resolve diagnostics, migrate affected credentials, or arrange and acknowledge the maintenance window; no apply writes"]
 R -->|Yes| E{"Operator chose --apply?"}
 E -->|No| F["Keep preview/check read-only"]
 E -->|Yes| J{"Does apply complete?"}
 J -->|Yes| G["Review generated authentication, screening settings and route activation. Run migrations separately."]
 J -->|No| I["Review the reported failure and any files already written before retrying"]
```

## Code flow

Scope: this is the Account Kit service/command path. Host UI, route policy and external systems remain host-owned unless named.

```mermaid
flowchart TD
 A["SetupAccountKit.run chooses a mode, parses explicit env overrides and calls inspectSetup"] --> A1{"Was --check supplied?"}
 A1 -->|Yes| A2{"Valid saved choices present?"}
 A2 -->|No| A3["Report invalid saved choices or tell the operator to run setup first"]
 A2 -->|Yes| C
 A1 -->|No| B["Load --input JSON or run prompts. Fresh defaults enable offline screening; legacy unverifiedActions input remains accepted without a prompt."]
 B --> C["When an existing installation is detected, run account-kit:retirement-impact for the proposed choices"]
 C --> R["planParsedSetup validates the inspected guard and provider and other choices, reconciles marked generated files and known legacy output, and preserves customised config, environment examples and migrations when choices are unchanged"]
 R --> OWN{"New output, valid ownership marker, or known legacy generated output?"}
 OWN -->|Yes| T["Plan safe update and config from policy.password and emailVerificationCompletionMode; application mode omits auth.signup."]
 OWN -->|No| Q["Report conflict, or keep customised config, environment examples or migrations with an action diagnostic when saved choices are unchanged."]
 Q --> P0
 T -->|Access-token choices| U["Generated config uses the selected lifetime and ability list"]
 T -->|Other choices| O
 U --> O["Generated route plan uses an active mount only when applicationRouteRevocation is confirmed"]
 O --> P0["Plan migration files with createMigrationRenderer for this plan, then log the JSON report"]
 P0 --> D{"Check, preview or apply?"}
 D -->|--check| E["Exit with configuration-validity result; no writes"]
 D -->|Preview| P["Exit nonzero on error diagnostics; no writes"]
 D -->|Apply| G{"Blocking diagnostics or apply conflict?"}
 G -->|Yes| H["Refuse application"]
 G -->|No| L["Run applySetup"]
 L -->|Completes| F["Report written count"]
 L -->|Failure before writing| H
 L -->|Interrupted after a write| I["Report files already written; follow US-ACCOUNT-77"]
 L -->|Published but cleanup fails| IC["Report cleanup failure; inspect saved and pending choices before retrying"]
```

**Code references:** [setup defaults](../src/setup/defaults.ts), [token prompts](../src/setup/prompts.ts), [choice parsing and retired-field validation](../src/setup/parse.ts), [compatibility normalisation and owned changes](../src/setup/changes.ts), [managed file plan](../src/setup/plan_managed_files.ts), [session integration plan](../src/setup/plan_session_config.ts), [marker format](../src/setup/owned_file_marker.ts), [managed-session parsing and production guard](../src/setup/session_config.ts), [generated configuration](../src/setup/generated_account_config.ts), [generated route exclusions](../src/setup/managed_routes.ts), [implementation](../commands/setup.ts), [planParsedSetup](../src/setup/plan.ts), [inspection](../src/setup/inspect.ts), [migration renderer](../src/setup/migration_source.ts), [retirement command](../commands/retirement_impact.ts), [guard inspection](../src/setup/guard_inspection.ts), [authentication diagnostics](../src/setup/validate_authentication.ts), [validate and retirementDiagnostics](../src/setup/validate.ts), [applySetup](../src/setup/apply.ts), [`tests/setup_command.spec.ts`](../tests/setup_command.spec.ts), [ownership and legacy-wrapper tests](../tests/setup_session_prerequisites.spec.ts)
