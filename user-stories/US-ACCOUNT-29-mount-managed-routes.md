# US-ACCOUNT-29 — Mount selected managed JSON routes

As an application integrator, I want to register the chosen service-backed endpoints so that I can reuse validated HTTP handlers while retaining host policy.

**Status:** Current when the application explicitly calls route registration
**Access:** Host chooses prefix, guard, enabled feature set, route exclusions and surrounding middleware; no frontend is supplied.
**Entry:** Import the default `managedRoutes` from `@kevinjohn/adonisjs-account-kit/services/managed_routes`, or resolve `account_kit.managed_routes` from the container, and call `managedRoutes.register(router, options)` from application routes. The Account Kit provider supplies this instance.
**Documentation:** [managed-http.md](../docs/guide/managed-http.md)
**Source:** [`src/http/managed.ts`](../src/http/managed.ts)
**Coverage:** [`tests/managed_http_route_registration.spec.ts`](../tests/managed_http_route_registration.spec.ts), [`tests/managed_http_live_account.spec.ts`](../tests/managed_http_live_account.spec.ts)

## Acceptance criteria

- **Inputs and result:** `managedRoutes.register(router, { prefix, guard, kit, enabled, ... })` registers the enabled route groups under the chosen prefix and guard, plus the [session CSRF endpoint when applicable](US-ACCOUNT-61-obtain-session-csrf-token.md); `kit()` is required, while `verificationRequired` defaults to `true` when omitted. Exclusions and callbacks are host configuration. Route conflicts are checked when the router commits. The host supplies the frontend. For the setup-generated cutover, see [US-ACCOUNT-73](US-ACCOUNT-73-activate-guided-managed-routes.md).

- For proof URL failures before a managed handler runs, the host can install the default `ManagedProofHeadersMiddleware` from `@kevinjohn/adonisjs-account-kit/middleware/proof_headers` before body parser and Shield. Use the [early server middleware wrapper](../docs/recipes/password-reset-existing-login.md#configure-and-mount-only-password-reset) with `server.use`, matching the mounted `prefix`, `strategy`, `enabled` and `except` selection; it applies `Cache-Control: no-store` and `Referrer-Policy: no-referrer` to matching proof routes before calling the next middleware. The default middleware registered by [configure](US-ACCOUNT-60-install-account-kit-package.md) takes no selection and reads the registered route inventory at request time.

- To preview the route list programmatically, call `planManagedRoutes(selection, existing?, alreadyRegistered?)` from the package’s `/http` subpath. It returns route definitions or rejects invalid selections and supplied collisions. Register separately to mount the routes.
- Selected handlers use the shared [managed request and response contract](REFERENCE.md#managed-request-and-response-boundary).
- An access-token selection with `authentication`, `registration`, `magicLinkLogin` or `socialAuthentication` requires `guard.publicCredential`. That option check precedes endpoint exclusions and also applies to a selection with private signup. Selecting `authentication` also requires `guard.credentialForRevocation`.
- When mounting `auth.signup` from v0.14.0, the host can opt into [private signup responses](US-ACCOUNT-02-create-and-verify-account.md) with `extensions.registration.hideAccountExistence: true`. Registration records that choice for [OpenAPI generation](US-ACCOUNT-30-generate-openapi.md).

## User flow

```mermaid
flowchart TD
 A["Integrator configures prefix, guard and selected feature groups"] --> B{"Are options valid and route names/paths conflict-free?"}
 B -->|No| C["Fail startup/route commit with conflict detail"]
 B -->|Yes| D["Register selected guarded JSON endpoints"]
 D --> E["Client requests endpoint; host policy and service validation run"]
```

## Code flow

Scope: this is the Account Kit service/command path. Host UI, route policy and external systems remain host-owned unless named.

```mermaid
flowchart TD
 S0["services/managed_routes resolves account_kit.managed_routes through app.booted; host may resolve the binding directly"] --> A["managedRoutes.register(router, options)"]
 A --> B{"Router uncommitted and options valid, including required guard callbacks?"}
 B -->|No| F
 B -->|Yes| C{"planManagedRoutes accepts selection and existing routes?"}
 C -->|No| F["Reject registration before serving requests"]
 C -->|Yes| H["mountManagedRoutes registers handlers and records mount options, including the private signup response choice when enabled"]
 H --> D["Router commit runs managed collision checks"]
 D --> E{"Committed route inventory valid?"}
 E -->|No| F
 E -->|Yes| G["Expose selected routes; no frontend is generated"]
 P["Host constructs ManagedProofHeadersMiddleware with route selection"] --> Q["planManagedRoutes selects proof routes"]
 Q --> R["handle matches request method and path, treating HEAD as GET and ignoring query string"]
 P0["Configure-installed middleware has no explicit selection"] --> Q0["handle reads registered routes from the request container"]
 Q0 --> R
 R -->|Proof route| S["applyProofHeaders before next middleware"]
 R -->|Other route| T["Call next middleware"]
 S --> T
```

**Code references:** [resolved managed-routes service](../services/managed_routes.ts), [provider binding](../providers/account_kit_provider.ts), [ManagedRoutes.register](../src/http/route_registration.ts), [route planning](../src/http/routes.ts), [option validation](../src/http/managed_options.ts), [early proof headers](../src/http/managed_proof_headers_middleware.ts), [proof-header failure and exclusion tests](../tests/managed_proof_headers.spec.ts), [`tests/managed_http_route_registration.spec.ts`](../tests/managed_http_route_registration.spec.ts), [`tests/managed_http_live_account.spec.ts`](../tests/managed_http_live_account.spec.ts)
