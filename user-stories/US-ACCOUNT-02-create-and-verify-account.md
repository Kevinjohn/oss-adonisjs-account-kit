# US-ACCOUNT-02 — Register an account

As a prospective account holder, I want to register so that the application creates an account according to its signup policy.

**Status:** Current when `registration` is enabled and its availability allows signup
**Access:** The `registration` capability must be enabled. Availability is `open`, `closed`, or `application`. In application mode the host authorises direct registration or provides `extensions.registration.admit` for managed signup. Setup-generated application-mode mounts exclude `auth.signup`.
**Entry:** Host calls `registration.register`, or mounts the managed public `auth.signup` route (`POST auth/signup`), which by default attempts sign-in with the same credentials after registration commits; verification is the separate action in [US-ACCOUNT-38](US-ACCOUNT-38-complete-email-verification.md).
**Documentation:** [registration.md](../docs/guide/registration.md)
**Source:** [`src/registration.ts`](../src/registration.ts)
**Coverage:** [`tests/registration.spec.ts`](../tests/registration.spec.ts), [`tests/registration_claim.spec.ts`](../tests/registration_claim.spec.ts), [managed signup tests](../tests/managed_http_signup.spec.ts)

## Acceptance criteria

- **Inputs and result:** `registration.register({ email, password, contextWords?, registrationData? })` returns the created account when `registration` is enabled; a disabled capability throws `E_ACCOUNT_KIT_CAPABILITY_DISABLED`. A taken address throws `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` when the request reaches the account write. `registrationData` is untrusted and is passed through configured `registration.mapFields`; availability and password rules come from config.
- Direct signup accepts optional trusted `contextWords`. Signup applies [new-password screening](US-ACCOUNT-70-configure-password-screening.md) using the validated, normalised email. A password refusal or required breach lookup outage prevents account and activation proof creation.
- **Default managed `auth.signup`:** after a successful `register`, or a reported committed registration follow-up failure, the handler attempts a login. When it succeeds the 201 response carries the represented account and, for an access-token guard, a bearer token; when the login fails the response is `registered: true, authenticated: false` and the account still exists. A direct service call may surface a delivery or observer error after creation commits.
- Managed signup rate-limits by request IP before running the default email, [password fields](REFERENCE.md#managed-password-fields) and optional `registrationData` validator or the host replacement. The default managed duplicate-email response is a 422 field error.
- Managed signup rejects `closed` with 403 and refuses application mode without an admission callback before throttling or validation. A configured `extensions.registration.admit({ email }, trx, context)` runs in either supported mode after password screening and field mapping, before checking for duplicate email and creating the account and activation proof. Resolve to admit, or throw `E_ACCOUNT_KIT_AUTHORIZATION` for a 403. Callback writes through `trx` roll back if registration fails. Direct registration leaves admission to its caller.
- **Private managed signup:** `extensions.registration.hideAccountExistence` gives eligible new and duplicate addresses the same 202 response with a generic message, including after committed delivery or observer failures. The handler issues no credential. New accounts still get an activation delivery attempt.

## User flow

```mermaid
flowchart TD
 A["Prospective account holder submits email, password and configured fields"] --> B{"Is signup available through this route?"}
 B -->|No| C["Reject signup"]
 B -->|Application-owned route| X{"Does the host permit signup?"}
 X -->|No| C
 X -->|Yes| P["Check the new password"]
 B -->|Managed route| P
 P -->|Password refused| R["Choose another password and retry signup"]
 P -->|Required screening unavailable| S["Retry when screening is available"]
 P -->|Passes on application-owned route| T
 P -->|Passes on managed route| H{"Does the configured admission check permit signup?"}
 H -->|Denied| C
 H -->|Admitted or no admission check| T{"Can the account be created?"}
 T -->|Email taken, default managed route| U["Show an email error"]
 T -->|Email taken, private managed route| A2["Show a generic inbox prompt"]
 T -->|Email taken, application-owned route| F
 T -->|Yes| D["Create inactive account and issue activation link"]
 D -->|Default managed route| E["Attempt sign-in, then show signed-in state or confirm registration without authentication"]
 D -->|Private managed route| A2
 D -->|Application-owned route| F["Application handles the registration result"]
```

## Code flow

```mermaid
flowchart TD
  A["Managed auth.signup calls assertPublicRegistration"] -->|Closed or application mode without admit| U["Refuse before throttling or validation"]
  A -->|Available| V["Consume IP budget, validate fields and check password policy"]
  V -->|Input refused| R0["Return validation or throttle response"]
  V -->|With admit| W["kit.managedHttp.registerWithAdmission checks capability and wraps admit with request context"]
  V -->|Without admit| B["kit.registration.register checks capability"]
  H["Host authorises application-mode signup and calls kit.registration.register"] --> B
  W --> C
  B --> C["register checks closed availability, normalises valid email and checks password rules"]
  C -->|Invalid email or password policy refusal| R0
  C -->|Valid| S["Screen common passwords, context terms and submitted email as configured; then run optional breach lookup"]
  S -->|Refused| R["Return screening error before mapping fields or creating the account"]
  S -->|Accepted| P["Map registration fields and prepare password"]
  P --> T{"Inside transaction: managed admission callback supplied?"}
  T -->|Yes| Q["Await admit with normalised email, transaction and HttpContext"]
  Q -->|Throws| Z["Roll back and propagate refusal; wrap committed-style errors as admission failures"]
  Q -->|Resolves| D["Check email uniqueness, create inactive account and store activation proof"]
  T -->|No| D
  D --> E["Commit and run activation delivery and lifecycle event"]
  D -->|Duplicate email| DUP["Throw E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED"]
  DUP -->|Default managed route| DUP422["Return the email field error"]
  DUP -->|Private managed route| P202["Return 202 with a generic message and no credential"]
  E -->|Direct call| F["Return created account or propagate committed follow-up failure"]
  E -->|Private managed; success or reported committed failure| P202
  E -->|Default managed; success or reported committed failure| G["Call authentication.login with same credentials"]
  G -->|Failure| NO["Return 201 with registered true and authenticated false"]
  G -->|Success| OK["Return 201 with represented account; access-token guard also supplies bearer token"]
```

**Code references:** [implementation](../src/registration.ts), [registration entry points](../src/account_kit.ts), [exception and code](../src/errors.ts), [`managed signup handler`](../src/http/handlers_registration.ts), [login handoff](US-ACCOUNT-03-sign-in.md#code-flow), [`assertPublicRegistration`](../src/managed_http.ts), [`tests/registration.spec.ts`](../tests/registration.spec.ts), [`tests/registration_claim.spec.ts`](../tests/registration_claim.spec.ts), [managed signup tests](../tests/managed_http_signup.spec.ts)
