# US-ACCOUNT-69 — Fake an Account Kit operation in a test

As an application developer, I want to replace a selected Account Kit method for one test so that I can check how my application handles a specific result.

**Status:** Current for application tests
**Access:** A booted host app with the Account Kit provider registered. Each app supports one active fake at a time.
**Entry:** Import `fakeAccountKit` from `@kevinjohn/adonisjs-account-kit/testing` and call `await fakeAccountKit(app, overrides)`.
**Documentation:** [Fake an account operation in a test](../docs/guide/usage.md#fake-an-account-operation-in-a-test)
**Source:** [Testing export](../src/testing/main.ts), [provider](../providers/account_kit_provider.ts)

## Acceptance criteria

- Pass the application and the capability methods to replace. Each capability accepts partial overrides. `managedHttp` is outside the typed override surface.
- Read the methods through the service inside the fake's scope. The default `/services/main` import and the container's `AccountKit` class and `account_kit.manager` bindings share the fake. Managed routes use it when their `kit()` resolver returns that same service. Omitted methods use their original implementation. If `socialAuthentication` is disabled, an explicitly overridden social method can still be read; omitted social methods throw the capability-disabled error.
- A missing provider binding or a second active fake raises a runtime exception. Keep tests that share one app sequential while a fake is active.
- Use a `using` binding to restore original methods at scope exit, including on failure. Call `restore()` to restore early. Repeated disposal has no effect.

## User flow

```mermaid
flowchart TD
  A["Choose a method and the result the test should receive"] --> B["Install the replacement in the test"]
  B --> C{"Provider registered and no active replacement?"}
  C -->|No| D["Correct the test setup"]
  C -->|Yes| E["Run the action through the application and check its response"]
  E --> F["Restore early or leave the test scope to restore automatically"]
```

## Code flow

Scope: provider-backed resolution and disposal of a fake. The host's assertions are application-owned.

```mermaid
flowchart TD
  A["fakeAccountKit(app, overrides)"] --> B{"AccountKitFakes binding exists?"}
  B -->|No| X["Throw RuntimeException"]
  B -->|Yes| C["Resolve AccountKitFakes and call install(overrides)"]
  C --> D{"Another fake is active?"}
  D -->|Yes| X
  D -->|No| E["Save overrides and return AccountKitFakeScope"]
  E --> F["Read a method on the service proxy from AccountKitFakes.wrap"]
  F --> G{"Method supplied in the override?"}
  G -->|Yes| H["Read the replacement"]
  G -->|No; capability available| I["Read the original method"]
  G -->|No; socialAuthentication disabled| U["Throw E_ACCOUNT_KIT_CAPABILITY_DISABLED"]
  H --> J["AccountKitFakeScope.restore or Symbol.dispose clears the overrides"]
  I --> J
  U --> J
```

**Code references:** [Testing entry](../src/testing/main.ts), [fake installation and proxy](../src/account_kit_fakes.ts), [scope disposal](../src/account_kit_fake_scope.ts), [override types](../src/types_testing.ts), [provider bindings](../providers/account_kit_provider.ts), [default import](../services/main.ts), [managed request resolver](../src/http/managed_execution.ts)
