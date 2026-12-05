# US-ACCOUNT-02 — Register an account

As a prospective account holder, I want to register so that the application creates an account according to its signup policy.

**Status:** Current when `registration` is enabled and its availability allows signup
**Access:** The `registration` capability must be enabled. Availability is `open`, `closed`, or `application`. In application mode direct callers provide an admission callback or the host provides `extensions.registration.admit` for managed signup. Setup-generated application-mode mounts exclude `auth.signup`.
**Entry:** Host calls `registration.register`, or mounts the managed public `auth.signup` route (`POST auth/signup`), which by default attempts sign-in with the same credentials after registration commits; verification is the separate action in [US-ACCOUNT-38](US-ACCOUNT-38-complete-email-verification.md).
**Documentation:** [Registration](../docs/guide/registration.md), [private managed signup](../docs/guide/registration.md#keep-account-existence-private-on-managed-signup)
**Source:** [`src/registration.ts`](../src/registration.ts)
**Coverage:** [`tests/registration.spec.ts`](../tests/registration.spec.ts), [`tests/registration_claim.spec.ts`](../tests/registration_claim.spec.ts), [managed signup tests](../tests/managed_http_signup.spec.ts)

## Acceptance criteria

- **Inputs and result:** `registration.register({ email, password?, contextWords?, registrationData? })` returns the created account when `registration` is enabled; a disabled capability throws `E_ACCOUNT_KIT_CAPABILITY_DISABLED`. `password` may be omitted only when `emailVerification` is enabled with `completionMode: 'set-password'` (email-first signup, creating a passwordless inactive account whose password is set during verification); omitting `password` in `'confirm-only'` mode or when `emailVerification` is disabled, or supplying an empty password, throws `E_ACCOUNT_KIT_INVALID_INPUT`. A taken address throws an instance of `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` when the request reaches the account write. Its inherited `code` is `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED`, with status 422 and field `email`. `registrationData` is untrusted and is passed through configured `registration.mapFields`; availability and password rules come from config.
- Direct signup accepts optional trusted `contextWords`. When a password is supplied, signup applies [new-password screening](US-ACCOUNT-70-configure-password-screening.md) using the validated, normalised email. A password refusal or required breach lookup outage prevents account and activation proof creation.
- **Default managed `auth.signup`:** after a successful `register`, or a reported committed registration follow-up failure, the handler attempts a login when a password was supplied. When it succeeds the 201 response carries the represented account and, for an access-token guard, a bearer token; when the login fails, or when a custom `extensions.registration.validate` omitted `password` for email-first signup, the response is `201 { registered: true, authenticated: false }` and the account still exists. A direct service call may surface a delivery or observer error after creation commits. The built-in validator requires both password fields. If the link expires before an email-first registrant sets a password, use [password recovery](US-ACCOUNT-01-recover-password.md) when enabled or the host’s recovery flow.
- Managed signup rate-limits by request IP before running the default email, [password fields](REFERENCE.md#managed-password-fields) and optional `registrationData` validator or the host replacement. The default managed duplicate-email response is a 422 field error.
- Managed signup rejects `closed` with 403 and refuses application mode without an admission callback before throttling or validation. A configured `extensions.registration.admit({ email }, trx, context)` runs in either supported mode after password screening and field mapping, before checking for duplicate email and creating the account and activation proof. Resolve to admit, or throw `E_ACCOUNT_KIT_AUTHORIZATION` for a 403. Before commit, callback writes through `trx` share the registration rollback. Failures reported after commit leave those writes in place. Direct registration passes `admit({ email }, trx)` as the second argument; application mode requires it, while open mode permits it.
- **Private managed signup from v0.14.0:** set `extensions.registration.hideAccountExistence: true` on the route mount. Eligible new and duplicate addresses receive 202 `{ message }` with `Cache-Control: no-store`, including after reported committed delivery or observer failures. The handler issues no credential. New accounts still get an activation delivery attempt. Admission and validation refusals still apply.

## User flow

```mermaid
flowchart TD
 A["Prospective account holder submits email and configured fields, with a password where required"] --> B{"Is signup available through this route?"}
 B -->|No| C["Reject signup"]
 B -->|Application-owned route| X{"Is the required admission callback available?"}
 X -->|Unavailable| C
 X -->|Available| P{"Was a password supplied?"}
 B -->|Managed route| M{"Does the request pass host checks, rate limits and field validation?"}
 M -->|No| M0["Show the refusal or wait before retrying a rate-limited request"]
 M -->|Yes| P
 P -->|Supplied| P2["Check the password"]
 P -->|Omitted and allowed| H
 P -->|Omitted and required| M0
 P2 -->|Password refused| R["Choose another password and retry signup"]
 P2 -->|Required screening unavailable| S["Retry when screening is available"]
 P2 -->|Accepted| H{"Does the configured admission check permit signup?"}
 H -->|Denied| C
 H -->|Admitted or no admission check| T{"Can the account be created?"}
 T -->|Email taken, default managed route| U["Show an email error"]
 T -->|Email taken, private managed route| A2["Show a generic inbox prompt"]
 T -->|Email taken, application-owned route| F
 T -->|Yes| D["Create inactive account and attempt activation delivery"]
 D -->|Default managed route with password| E["Attempt sign-in, then show signed-in state or confirm registration without authentication"]
 D -->|Default managed route without password| E2["Confirm registration. Use the activation link to set a password, then sign in."]
 D -->|Private managed route| A2
 D -->|Application-owned route| F["Application handles the registration result"]
```

## Code flow

```mermaid
flowchart TD
  A0["Managed auth.signup enters executeManagedRequest"] -->|Shield prerequisite and matching guard accepted| A["Handler sets no-store and calls assertPublicRegistration"]
  A0 -->|Shared precondition fails| U0["Refuse before the signup handler"]
  A -->|Closed or application mode without admit| U["Refuse before throttling or validation"]
  A -->|Available| V["Consume IP budget, validate fields and check password policy"]
  V -->|Input refused| R0["Return validation or throttle response"]
  V -->|With admit| W["Wrap extensions.registration.admit with request context and call kit.registration.register"]
  V -->|Without admit| B["kit.registration.register checks capability"]
  H["Host calls kit.registration.register with optional admit callback"] --> B
  W --> B
  B --> C["register checks availability and required admission callback, normalises valid email and checks password rules"]
  C -->|Closed, missing required admission or invalid input| R1["Throw a service error before writing. Direct caller handles it. Managed wrapper maps supported errors."]
  C -->|Passwordless signup allowed| P
  C -->|Password supplied and valid| S["Screen common passwords, context terms and submitted email as configured; then run optional breach lookup"]
  S -->|Refused| R["Return screening error before mapping fields or creating the account"]
  S -->|Accepted| P["Map registration fields; prepare supplied password or use null"]
  P --> T{"Inside transaction: admission callback supplied?"}
  T -->|Yes| Q["Await admit with normalised email and transaction; managed wrapper also supplies HttpContext"]
  Q -->|Throws| Z["Attempt rollback and propagate refusal. Wrap committed-style errors as admission failures."]
  Q -->|Resolves| D{"Can the address be registered?"}
  T -->|No| D
  D -->|Available| CREATE["Create inactive account and store activation proof in the transaction"]
  CREATE --> E["Commit and run activation delivery and lifecycle event"]
  D -->|Existing email| DUP["Throw registration duplicate exception: code E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED, status 422, field email"]
  CREATE -->|Unique email conflict| DUP
  DUP -->|Direct call| ERR["Propagate the duplicate exception"]
  DUP -->|Default managed route| DUP422["Return the 422 email field error"]
  DUP -->|Private managed route| LOG["Log duplicate outcome privately"]
  LOG --> P202["Return 202 with a generic message and no credential"]
  E -->|Direct call| F["Return created account or propagate committed follow-up failure"]
  E -->|Private managed success or reported committed failure| P202
  E -->|Default managed outcome without password| NO
  E -->|Default managed outcome with password| G["Call authentication.login with same credentials"]
  G -->|Failure| NO["Return 201 with registered true and authenticated false"]
  G -->|Success| OK["Return 201 with represented account; access-token guard also supplies bearer token"]
```

**Code references:** [implementation](../src/registration.ts), [registration entry points](../src/account_kit.ts), [exception and code](../src/errors.ts), [shared managed request checks](../src/http/managed_execution.ts), [`managed signup handler`](../src/http/handlers_registration.ts), [login handoff](US-ACCOUNT-03-sign-in.md#code-flow), [`assertPublicRegistration`](../src/managed_http.ts), [`tests/registration.spec.ts`](../tests/registration.spec.ts), [`tests/registration_claim.spec.ts`](../tests/registration_claim.spec.ts), [managed signup tests](../tests/managed_http_signup.spec.ts)
