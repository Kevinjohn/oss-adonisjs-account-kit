# US-ACCOUNT-65 — Register configuration callbacks from a provider

As an application integrator, I want to register callbacks from an application provider so that my config files can hold options without importing application services.

**Status:** Current with the Account Kit provider
**Access:** Application boot code, before the first Account Kit configuration resolution.
**Entry:** In the application provider's `boot()`, resolve `AccountKitCallbackConfiguration` by class and call `register(factory)`.
**Documentation:** [Registering callbacks from a provider](../README.md#registering-callbacks-from-a-provider)
**Source:** [Account Kit registry](../src/account_kit_callback_configuration.ts)
**Coverage:** [Registry and service resolution tests](../tests/callback_registry.spec.ts)

## Acceptance criteria

- Register one factory. It can return the callback object directly or through a promise. The registry resolves the factory lazily and caches the result. Resolving Account Kit or running `account-kit:doctor` can trigger configuration resolution.
- The [supported callback keys](../README.md#registering-callbacks-from-a-provider) may be supplied inline or by the registry. Defining the same field in both places fails with `E_ACCOUNT_KIT_INVALID_CONFIGURATION` during resolution. A second registration or a registration after resolution starts fails when called.
- `defineConfig` checks inline options first. During resolution, its config provider merges registered callbacks and checks the final required callbacks, including the `users` adapter and authorisation callbacks for enabled invitations. You can supply every callback inline and leave the registry empty.
- Missing configuration or a plain config object causes service construction to fail and the diagnostic to report missing configuration. A custom AdonisJS config provider runs its own resolver without automatically merging callbacks.
- The factory runs while the package service is being built. Resolve application services that depend on `AccountKit` inside the callbacks.

## User flow

```mermaid
flowchart TD
    A["Choose which callbacks to move out of the configuration file"] --> B["Register their factory in the application's provider"]
    B --> C{"Registration accepted before the registry first resolves?"}
    C -->|No| D["Correct provider boot order or remove duplicate registration"]
    C -->|Yes| E["Resolve the service or run the Account Kit diagnostic"]
    E --> F{"Do the resolved callbacks and options pass validation?"}
    F -->|No| G["Correct the configuration or factory"]
    F -->|Yes| H["Use the service or inspect the diagnostic results"]
```

## Code flow

```mermaid
flowchart TD
    A["Host provider boot resolves AccountKitCallbackConfiguration and calls register(factory)"] --> B{"Factory already registered or resolution started?"}
    B -->|Yes| X["Throw E_ACCOUNT_KIT_INVALID_CONFIGURATION"]
    B -->|No| C["Store factory for lazy resolution"]
    C --> E["Account Kit service or doctor calls resolveAccountKitConfig"]
    E -->|Missing config| M["Return undefined; service refuses or doctor reports missing config"]
    E -->|Resolution fails| I["Reject configuration resolution"]
    E -->|Present| Q{"Which Account Kit config value?"}
    Q -->|Plain object, not a config provider| M
    Q -->|Custom AdonisJS config provider| R["Run its own resolver; no automatic callback merge"]
    R -->|Resolution fails| I
    R -->|No config returned| M
    Q -->|Account Kit defineConfig provider| G["resolveRegisteredCallbacks resolves factory and validates merged config"]
    G -->|Failure| I
    G -->|Success| J{"Caller?"}
    R -->|Config returned| J
    J -->|Service provider| H["Construct service with resolved configuration"]
    J -->|Doctor| K["AccountKitDoctor passes resolved config to runDoctor"]
```

For the diagnostic checks after config resolution, see [US-ACCOUNT-32](US-ACCOUNT-32-diagnose-account-kit.md).

**Code references:** [CallbackConfiguration](../src/callback_configuration.ts), [Account Kit provider](../providers/account_kit_provider.ts), [doctor command](../commands/doctor.ts), [resolveAccountKitConfig](../src/config_resolution.ts), [resolveConfig](../src/config.ts).
