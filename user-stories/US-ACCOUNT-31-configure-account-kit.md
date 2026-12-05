# US-ACCOUNT-31 — Preview and apply Account Kit setup

As an application operator, I want to configure package integration from reviewed setup choices so that I can generate a consistent starting point without overwriting owner files.

**Status:** Operator
**Access:** Existing conflicts block apply. If login-method retirement is proposed, its impact inventory must be available, no affected account may remain, and the operator must acknowledge the configured maintenance window with `--retirement-maintenance-window`. The host still owns guard, policies, route activation and migration execution.
**Entry:** Run `account-kit:setup` interactively or `--input`; preview by default, then `--apply` or `--check`.
**Documentation:** [setup.md](../docs/guide/setup.md)
**Source:** [`commands/setup.ts`](../commands/setup.ts)
**Coverage:** [`tests/setup_command.spec.ts`](../tests/setup_command.spec.ts)

## Acceptance criteria

- **Inputs and result:** `account-kit:setup` accepts the interactive prompts or the same JSON keys with `--input`; defaults, exact prompt labels, options and conditional questions are listed in the [setup choices reference](../docs/reference/setup-choices.md#interactive-interview). No flag previews by default, `--apply` writes a conflict-free plan, `--check` inspects saved choices, and `--production` adds deployment checks. It writes selected integration files only; migration execution, guard policy and active route cutover remain operator-controlled.
- Removing an existing password, magic-link or social login method is blocked when the impact inventory is unavailable or any account would lose its last usable method. With zero affected accounts, apply still requires `--retirement-maintenance-window` to acknowledge a host-operated maintenance window. The flag does not lock credentials or prevent concurrent changes; the operator must enforce the window.

- Setup uses the [shared migration destination and ordering rules](../docs/guide/setup.md#reconfigure-saved-choices). Destination errors are blocking diagnostics. The host supplies the generated configuration’s callbacks, either inline or through the [provider callback registry](US-ACCOUNT-65-register-provider-callbacks.md).

- Repeat `--env=NAME=value` to supply explicit environment overrides; names must be valid and unique. Setup does not use ambient shell values for this inspection. Use `--env=NODE_ENV=production` to select production-mode dotenv files; `--production` adds deployment checks but does not select the dotenv mode. An explicit override takes precedence over files. Dotenv lookup then checks the mode-specific local file, the generic local file outside test/testing, the mode-specific file, and finally the base file. See [selected environment resolution](../src/setup/selected_environment_values.ts).
- Fresh choices enable common-password and account-email screening and set `policy.emailVerificationCompletionMode` to `set-password`. JSON choices can set either screening flag or choose `set-password` / `confirm-only` for verification completion (`confirm-only` requires `emailVerification` in `features`), and older saved choices can omit them without breaking `--check` or no-op interactive reconfiguration. Generated managed routes exclude `auth.signup` when registration availability is `application`. See [setup policy settings](../docs/reference/setup-choices.md).
- From v0.14.0, fresh interactive access-token choices start with a `1h` lifetime and no abilities. Prompts are seeded from saved token choices when present. Setup requires a positive lifetime and writes it and the chosen ability list to the generated config. See [token setup choices](../docs/reference/setup-choices.md#features-user-and-authentication) and the [release note on token defaults](../docs/guide/authentication.md#token-guard-requirements).
- Apply can write the active managed mount when the reviewed choices confirm `authentication.applicationRouteRevocation`. The operator verifies revocation before selecting this option and still runs migrations separately.
- When saved choices are unchanged, a customised generated account config, environment example or existing migration is kept with an action diagnostic. Files reported as conflicts block apply.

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
 A["account-kit:setup inspects files"] --> A1{"Was --check supplied?"}
 A1 -->|Yes| A2{"Valid saved choices present?"}
 A2 -->|No| A3["Refuse with run-setup-first diagnostic"]
 A2 -->|Yes| C
 A1 -->|No| B["Load --input JSON or run prompts. buildDefaultSetupChoices enables offline screening for fresh defaults."]
 B --> C["When an existing installation is detected, run readRetirementInventory for the proposed retirement"]
 C --> R["planSetup validates choices and preserves customised generated files and migrations when saved choices are unchanged"]
 R --> T["Plan config from policy.password and emailVerificationCompletionMode. In application mode listManagedExclusions omits auth.signup."]
 T -->|Access-token choices| U["Generated config uses the selected lifetime and ability list"]
 T -->|Other choices| O
 U --> O["Generated route plan uses an active mount only when applicationRouteRevocation is confirmed"]
 O --> P0["Log the JSON plan report"]
 P0 --> D{"Check, preview or apply?"}
 D -->|--check| E["Exit with configuration-validity result; no writes"]
 D -->|Preview| P["Exit nonzero on error diagnostics; no writes"]
 D -->|Apply| G{"Blocking diagnostics or apply conflict?"}
 G -->|Yes| H["Refuse application"]
 G -->|No| L["Run applySetup"]
 L -->|Completes| F["Report written count"]
 L -->|Failure before writing| H
 L -->|Interrupted after a write| I["Report files already written; review before rerunning"]
```

**Code references:** [setup defaults](../src/setup/defaults.ts), [token prompts](../src/setup/prompts.ts), [choice parsing](../src/setup/parse.ts), [generated configuration](../src/setup/generated_account_config.ts), [generated route exclusions](../src/setup/managed_routes.ts), [implementation](../commands/setup.ts), [planSetup](../src/setup/plan.ts), [validate and retirementDiagnostics](../src/setup/validate.ts), [applySetup](../src/setup/apply.ts), [`tests/setup_command.spec.ts`](../tests/setup_command.spec.ts)
