# US-ACCOUNT-70 — Configure screening for new passwords

As an application integrator, I want to configure screening for new passwords so that I can refuse commonly used, account-related or known breached passwords.

**Status:** Current when screening is configured
**Access:** Host application configuration. Offline checks and optional breach lookup are independently configurable.
**Entry:** Start with fresh `account-kit:setup` choices or set the screening options on `passwordPolicy` in `defineConfig`. Host-owned service callers can also supply trusted `contextWords` for an individual operation.
**Documentation:** [Screen new passwords](../docs/guide/registration.md#screen-new-passwords), [Error codes](../docs/reference/errors.md)
**Source:** [Password policy configuration](../src/config_password_rules.ts)

## Acceptance criteria

| Setting                | Value and default                                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rejectCommon`         | Optional boolean. Enabled in fresh setup choices, defaults to `false` when omitted in `defineConfig`. Refuses a whole-password match against the bundled list.            |
| `rejectAccountEmail`   | Optional boolean. Enabled in fresh setup choices, defaults to `false` when omitted in `defineConfig`. Refuses a password containing the relevant email or its local part. |
| `contextWords`         | Optional array of strings, default empty. Direct operation inputs can add trusted terms. Managed handlers only use configured terms.                                      |
| `breached`             | Optional object, omitted by default. Enables the Pwned Passwords range lookup.                                                                                            |
| `breached.failureMode` | Required when `breached` is set. `open` continues on lookup failure, and `closed` stops with a retryable outage error. Both modes refuse a confirmed match.               |
| `breached.timeoutMs`   | Optional integer from 1 to 3,000 milliseconds. Defaults to 1,000 and covers reading the response body.                                                                    |

- JSON setup input accepts either screening flag independently. Existing choices that omit a flag retain the raw configuration default for that flag.
- New-password lengths count Unicode code points. The built-in bounds are 8 to 256, with configured rules able to narrow them. The default managed validators and OpenAPI schemas use the same built-in bounds.
- Invalid screening configuration throws `E_ACCOUNT_KIT_INVALID_CONFIGURATION`. Offline comparisons use Unicode NFKC normalisation and lowercase for comparison. Context terms are trimmed, must have at least four Unicode code points and match anywhere in the password. Credential storage uses the original password.
- The first enabled common-password check loads the bundled digest tables. The local check compares the normalised password against both tables.
- The breach check sends the first five characters of the password's hexadecimal SHA-1 hash over HTTPS and checks the returned suffixes locally. The lookup completes before the operation opens its write transaction.
- Common, context and breached password errors map to distinct 422 field errors on `password` or `newPassword`. A required lookup outage maps to 503 with `E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE`. Choose another password after a match, or retry after a required lookup outage. See [public error mapping](US-ACCOUNT-67-map-account-errors.md).
- Screening applies when [registering](US-ACCOUNT-02-create-and-verify-account.md), [accepting an invitation](US-ACCOUNT-09-accept-invitation.md), [changing a password](US-ACCOUNT-05-change-password.md), [completing a reset](US-ACCOUNT-01-recover-password.md) or [activating an account](US-ACCOUNT-38-complete-email-verification.md). Existing-password [sign-in](US-ACCOUNT-03-sign-in.md) continues to verify the stored credential. Operator [invitation](US-ACCOUNT-36-use-operator-account-commands.md) and [reset-link](US-ACCOUNT-52-issue-reset-link-as-operator.md) commands issue proofs whose recipients choose a screened password at redemption.

## User flow

```mermaid
flowchart TD
  A["Generate fresh setup choices with both offline checks on, or choose password screening rules in application configuration"] --> B{"Are the settings valid?"}
  B -->|No| C["Correct the configuration"]
  B -->|Yes| D["An account holder submits a new password"]
  D --> E{"Result of configured screening?"}
  E -->|Length, policy or screening refuses| F["Choose another password"]
  E -->|Required lookup unavailable| G["Retry when screening is available"]
  E -->|Screening permits continuation| H["Continue with the password operation"]
```

## Code flow

```mermaid
flowchart TD
  G["buildDefaultSetupChoices enables rejectCommon and rejectAccountEmail"] --> H["Generated config passes choices.policy.password to defineConfig"]
  H --> A
  A["defineConfig calls resolveConfig and resolvePasswordRules"] --> B{"Are screening options valid?"}
  B -->|No| C["Throw E_ACCOUNT_KIT_INVALID_CONFIGURATION"]
  B -->|Yes| D["Default omitted screening flags to false and freeze resolved passwordPolicy"]
  D --> P{"Does the operation set a password?"}
  P -->|Email-first registration or confirm-only verification| SK["Continue the owning operation without password screening"]
  P -->|Yes| E["Password operation calls isPasswordAllowed with code-point bounds, then invokes screenPasswordLocally, which uses CommonPasswordLookup when rejectCommon is enabled"]
  E -->|Basic password policy refuses| X["Return the operation’s password policy error"]
  E -->|Common or context match| F["Throw the field-specific screening error"]
  E -->|Pass| I{"Registration?"}
  I -->|Yes| J["screenAccountEmail uses normalised signup email"]
  J -->|Context match| F
  J -->|Pass| K["screenBreachedPassword before password preparation and write transaction"]
  I -->|Other operations, after change throttle if applicable| K
  K -->|Confirmed breach| F
  K -->|Lookup unavailable and failureMode closed| L["Throw E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE"]
  K -->|Lookup passes, omitted, or unavailable and failureMode open| M{"Registration?"}
  M -->|Yes| N["Resume register with registration field mapping"]
  M -->|No| O["Resume owning operation; screenAccountEmail runs within its write transaction"]
```

[Email-first registration](US-ACCOUNT-02-create-and-verify-account.md) and [confirm-only verification](US-ACCOUNT-38-complete-email-verification.md) can run without setting a password. The linked operation stories trace the checks around this screening, including proof consumption, rollback and final response.

**Code references:** [fresh setup defaults](../src/setup/defaults.ts), [generated configuration](../src/setup/generated_account_config.ts), [code-point count and policy](../src/password.ts), [managed validators](../src/http/validators.ts), [defineConfig and resolveConfig](../src/config.ts), [resolvePasswordRules](../src/config_password_rules.ts), [operation inputs](../src/types_operations.ts), [registration mode](../src/registration.ts), [verification mode](../src/verification.ts), [local and email screening](../src/password_screening.ts), [breach lookup](../src/breached_password.ts), [error definitions](../src/errors.ts), [public status and code mapping](../src/error_identity.ts)
