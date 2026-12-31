# US-ACCOUNT-20 — Sign in with a social provider

As a person with a configured provider identity, I want to sign in through Google or GitHub so that I can use an account under the host signup policy.

**Status:** Current when `socialAuthentication` is enabled with a configured provider
**Access:** Provider state binds the callback and the initiating client's verifier binds credential redemption. Confirmed relationships may sign in under closed registration if the account passes `canAccess`. New accounts follow the shared registration policy.
**Entry:** Host calls `socialAuthentication.begin({ provider, intent: 'login', clientChallenge, context? })`, or a managed client posts to `auth.oauth.redirect`.
**Documentation:** [Social authentication](../docs/guide/social-authentication.md) and [managed social routes](../docs/guide/managed-social.md#endpoints)
**Source:** [Service entry points](../src/social_identity.ts), [managed provider handlers](../src/http/social.ts)
**Coverage:** [Handoff](../tests/social_identity_handoff.spec.ts), [continuation](../tests/social_identity_continuation.spec.ts), [managed social](../tests/managed_social_http.spec.ts)

## Acceptance criteria

- `begin` accepts `google` or `github` when configured, `intent: 'login'`, a 43-character base64url SHA-256 `clientChallenge` and optional adapter `context`. It returns `{ state, url }`. The host sends the callback as `{ state, callback, provider?, intent?, admit? }`. Managed begin defaults to login and returns `{ authorizationUrl }`. The session strategy generates and retains its verifier, and the access-token client supplies a challenge and retains its verifier. Session POST routes require Shield CSRF.
- A confirmed linked subject yields `linked` and a handoff. A matching address without that relationship yields `link_required`. Missing email, configured field mapping or application signup policy yields a `new` continuation when signup is available. Submit `completeRegistration({ continuation, email?, registrationData?, admit? })` through trusted host code or managed `auth.oauth.registration`. The stored provider email takes precedence. Application signup requires the trusted `admit({ provider, subject, email }, trx)` callback. The managed mount supplies it as `extensions.social.admit`. An existing email found during continuation can consume the continuation without creating an account.
- An unverified provider email creates an inactive account with a pending identity. Creation and a repeat login for that pending identity can send an activation provision; `socialAuthentication` configuration requires `emailVerification`. Start confirmation with `beginConfirmation({ provider, verificationToken, clientChallenge, context? })` or managed `auth.oauth.confirmation`. The fresh callback must match the same pending subject. Managed access-token confirmation forwards `intent: 'confirm'` along with the provider code and state to `auth.oauth.complete`.
- A matching email found inside continuation completion commits consumption and returns `link_required`. A unique-email collision during creation rolls the transaction back and also returns `link_required`, leaving the continuation unconsumed.
- A verified social signup accepts all live invitations for the account email in the account-creation transaction when `invitations` is enabled. Host acceptance callbacks run before commit; a refusal rolls the signup back. After commit, invitation follow-up failures are reported as committed failures.
- `redeemHandoff({ code, verifier, guard })` accepts a two-minute one-use code and a 43–128 character unreserved PKCE verifier. The transaction checks the challenge, access decision, current revision and original confirmed association. After it commits, the service issues and rechecks the selected credential and returns `{ account, credential, provider }`. An issuance failure after consumption requires a fresh flow.
- Managed session completion redeems with the stored verifier and returns `{ status, account }`. Managed access-token completion returns `{ status, code }`; post `{ code, verifier }` to `auth.oauth.token` for `{ account, token }`. A committed callback, registration or token exchange follow-up failure can return 202 `{ committed: true }`; reconcile before restarting with fresh state.
- Handoff redemption joins the [shared credential issuance path](US-ACCOUNT-03-sign-in.md#code-flow) after consuming the code. The [configured token defaults](../docs/guide/authentication.md#token-guard-requirements) apply at redemption.

## User flow

```mermaid
flowchart TD
 A["Start sign-in and follow the provider URL"] --> B{"Does the provider callback validate?"}
 B -->|Refused or expired| X["Start again when ready"]
 B -->|Accepted| R{"What does the sign-in return?"}
 R -->|Matching existing email| L["Sign in to the existing account and link separately"]
 R -->|More information or signup decision needed| I["Submit missing details to finish registration"]
 I --> R
 R -->|Email confirmation needed| E["Use the activation email and return through the same provider identity"]
 E --> B
 R -->|Signup refused| F["See signup refusal"]
 R -->|Committed follow-up fault| G["Reconcile account state before starting a fresh flow"]
 R -->|Ready to sign in| H{"How is the verifier held?"}
 H -->|Managed browser session| U["Server exchanges the handoff using its stored verifier"]
 U -->|Accepted| S["Receive signed-in account"]
 U -->|Refused| X
 H -->|Managed bearer client| T["Exchange the handoff using the original verifier"]
 T -->|Accepted| ST["Receive the account and a bearer token"]
 T -->|Refused| X
 H -->|Direct service| TH["Host exchanges the handoff with the original verifier and its chosen guard"]
 TH -->|Accepted| SH["Host receives the account and credential"]
 TH -->|Refused| X
```

## Code flow

Scope: host service and managed strategy entry points through sign-in. See [US-ACCOUNT-21](US-ACCOUNT-21-link-social-identity.md) for the separate linking journey.

### Begin and callback

```mermaid
flowchart TD
 A["Host or managed redirect chooses provider; session generates verifier and challenge, bearer supplies challenge"] --> B["begin stores login state and requests provider URL"]
 Y["Host beginConfirmation or managed confirmation validates activation proof and pending identity"] --> B2["Store confirm state and request provider URL"]
 B2 -->|Refused| X
 B2 -->|URL creation fails after commit| Z
 B2 -->|URL returned| C
 B -->|Refused| X["Propagate refusal"]
 B -->|URL creation fails after commit| Z["Attempt state deletion; propagate failure or aggregate cleanup failure"]
 B -->|URL returned| C{"Callback caller?"}
 C -->|Managed session| S["GET callback restores saved verifier and intent"]
 C -->|Managed bearer| T["POST auth.oauth.complete forwards code and state; intent defaults to login"]
 C -->|Direct service| H["Host calls social.callback with state and provider context"]
 S --> D["completeSocialCallback resolves provider profile"]
 T --> D
 H --> D
 D -->|Refused| X
 D --> E["Before consuming state, lock a bound account or associated account; for a verified signup also lock the current email holder and relevant inviters, then recheck the association"]
 E -->|Transaction refused| X
 E -->|Accepted| N["Continue to callback outcomes below"]
```

### Callback outcomes

```mermaid
flowchart TD
 A["completeSocialCallback transaction"] --> B{"Intent?"}
 B -->|Confirm pending subject| C["completeActivationByHash consumes activation proof and confirms association"]
 B -->|Login| D{"Provider identity and signup result?"}
 D -->|Confirmed and allowed| H["createHandoff stores challenge, association and revision"]
 C --> H
 D -->|Matching address without relationship| L["Commit and return link_required"]
 D -->|Pending identity on inactive account| P["Commit pending result; attempt activation delivery; return emailVerificationRequired"]
 D -->|Missing or denied owner, or closed signup| X["Roll back and refuse"]
 D -->|New account| R["Continue to registration below"]
 H --> K["Commit; run applicable invitation follow-ups; return handoff"]
 P -->|Follow-up fault| F["Report committed fault; managed response may acknowledge commit"]
 K -->|Follow-up fault| F
 K -->|Success| G["Continue to handoff redemption below"]
```

### New-account registration

```mermaid
flowchart TD
 A{"Callback needs more details or application policy?"} -->|Yes| B["Commit continuation; managed session rebinds verifier"]
 B --> C["Host completeRegistration or managed registration consumes continuation and checks profile and email"]
 C -->|Existing email| L["Commit consumption; return link_required"]
 C -->|Refused| X["Roll back and refuse"]
 A -->|No| D["createAccount applies policy and mapping; create account and association"]
 C -->|Eligible| D
 D -->|Email collision| E["Roll back state or continuation consumption; return link_required"]
 D -->|Other refusal| X
 D -->|Unverified email| F["Commit pending result; attempt activation delivery; return emailVerificationRequired"]
 D -->|Verified email| G["createHandoff stores challenge, association and revision"]
 G --> H["Commit; run applicable invitation follow-ups; return handoff"]
 F -->|Follow-up fault| I["Report committed fault; managed response may acknowledge commit"]
 H -->|Follow-up fault| I
 H -->|Success| J["Continue to handoff redemption below"]
```

### Handoff redemption

```mermaid
flowchart TD
 A{"Handoff caller?"} -->|Direct service| B["Host calls redeemHandoff with original verifier and guard"]
 A -->|Managed session| C["finishHandoff redeems with saved verifier and request guard"]
 A -->|Managed bearer| D["Return code; auth.oauth.token receives code and original verifier"]
 B --> E["redeemSocialHandoff consumes code under account lock; checks verifier, access, revision and association"]
 C --> E
 D --> E
 E -->|Refused| F["Roll back consumption and propagate refusal"]
 E -->|Accepted| G["Commit code consumption"]
 G -->|Committed fault| H["Report committed fault; managed response may acknowledge commit"]
 G -->|Success| I["establishCredential issues and rechecks account, revision and association"]
 I -->|Failure| J["Attempt applicable credential cleanup; restart with fresh state"]
 I -->|Success| K["Return account, credential and provider to host; session returns status and account, bearer returns account and token"]
```

**Code references:** [social configuration requirements](../src/config_social_authentication.ts), [begin and confirmation](../src/social_identity.ts), [callback](../src/social_callback.ts), [registration continuation](../src/social_registration.ts), [account creation](../src/social_account_creation.ts), [handoff](../src/social_handoff.ts), [credential issuance](../src/credential_issuance.ts), [managed handlers](../src/http/social.ts), [session state](../src/http/social_session_state.ts), [activation](../src/activation_claim.ts), [managed error and committed response](../src/http/managed.ts)
