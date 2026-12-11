# US-ACCOUNT-73 — Activate guided managed routes

As an application operator, I want to prove that existing application routes reject old credentials before switching on the generated managed routes so that credential changes are enforced across both integrations.

**Status:** Operator
**Access:** Requires guided setup with a selected guard and managed routes, permission to migrate the application database, and a disposable account in the target environment.
**Entry:** Follow the first [setup apply](US-ACCOUNT-31-configure-account-kit.md) with `authentication.applicationRouteRevocation` set to `false`.
**Documentation:** [Prove revocation before route activation](../docs/guide/setup.md#prove-revocation-before-route-activation)
**Source:** [Managed-file plan](../src/setup/plan_managed_files.ts), [route generation](../src/setup/generated_routes.ts), [generated guard and middleware](../src/setup/generated_http.ts)

## Acceptance criteria

- The first apply writes the integration and a disabled route file. Review and run the migrations separately. Register the generated access middleware on a host-owned route outside the managed prefix and use the generated adapter to sign in with Account Kit.
- Session integration supplies a host CSRF bootstrap, keeps the regenerated session cookie and sends the CSRF token for writes. Token integration supplies the guard's public bearer credential in the `Authorization` header.
- Verify that the original credential succeeds on the host route, then change or reset the password, or apply and lift a restriction when authentication is the only selected operation. The original credential must then get 401. For the restriction case, also prove a newly issued credential succeeds after lifting it.
- After recording that evidence, set `applicationRouteRevocation` to `true` and apply the reviewed choices again. Setup uses the acknowledgement to generate the active registration and still refuses blocking diagnostics or file conflicts. Keep the routes off if the host check fails. The setup report leaves runtime verification pending.

## User flow

```mermaid
flowchart TD
  A["Apply with managed routes switched off"] --> B["Run reviewed migrations and wire a host route and sign-in"]
  B --> C["Sign in and call the host route with the issued credential"]
  C -->|Refused| F["Correct the integration and leave managed routes off"]
  C -->|Accepted| D["Change credentials, or apply and lift a restriction"]
  D --> E{"Does the original credential now get 401 and, after restriction, does a fresh one work?"}
  E -->|No| F
  E -->|Yes| G["Record the result, confirm revocation and apply the reviewed choices"]
  G -->|Conflict or failure| F2["Inspect setup diagnostics and any reported writes before retrying"]
  G -->|Applied| H["Generated managed routes are ready for a host smoke test"]
```

## Code flow

```mermaid
flowchart TD
  A["SetupAccountKit.run calls planParsedSetup"] --> B["planManagedFiles builds the adapter and access middleware; resolveRouteSource selects the disabled mount"]
  B --> C["applySetup writes reviewed files; operator runs Lucid migrations"]
  C --> D["Host login calls authentication.login with accountKitGuard.forRequest"]
  D -->|Session| E["Retain the session cookie and use host CSRF for writes"]
  D -->|Access token| F["Send the issued bearer from publicCredential"]
  E --> G
  F --> G["Generated middleware checks the original credential on the host route, before and after the selected Account Kit operation"]
  G -->|Evidence missing| X["Host keeps applicationRouteRevocation false"]
  G -->|Evidence confirmed| H["Operator sets applicationRouteRevocation and reruns SetupAccountKit.run"]
  H --> I{"Plan allows apply?"}
  I -->|No| J["Report diagnostics or file conflicts"]
  I -->|Yes| K["applySetup publishes the active file from resolveRouteSource"]
  K --> L["On application boot the generated file calls managedRoutes.register"]
```

**Code references:** [setup command](../commands/setup.ts), [managed-file plan](../src/setup/plan_managed_files.ts), [route selection](../src/setup/generated_sources.ts), [route registration source](../src/setup/generated_routes.ts), [apply](../src/setup/apply.ts), [login and current credential](../src/authentication.ts), [manual revocation protocol](../docs/guide/setup.md#prove-revocation-before-route-activation)
