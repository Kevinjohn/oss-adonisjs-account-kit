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

```mermaid
flowchart TD
 A["Host begin or auth.oauth.redirect; managed session generates challenge and verifier"] --> B["begin validates provider and challenge, stores login state and requests provider URL"]
 B -->|Validation or persistence refusal| X["Return error"]
 B -->|Provider URL creation fails after state commit| X0["Attempt state deletion; propagate provider error, or aggregate it with cleanup failure"]
 B -->|Managed session URL returned| B0["Retain verifier with the state"]
 B0 --> CS["Managed session GET callback reads code and state and restores saved verifier and intent"]
 B -->|Host or managed token URL returned| C0{"Who handles the provider response?"}
 Y["Host beginConfirmation or auth.oauth.confirmation checks activation proof and pending identity, then stores confirm state and returns provider URL"] --> C0
 Y -->|Refusal| X
 C0 -->|Managed session| CS
 C0 -->|Managed bearer| CT["POST auth.oauth.complete with code and state. Intent defaults to login."]
 C0 -->|Direct service| CH["Host calls social.callback with state and provider callback context"]
 CS -->|Session state or provider response refused| X
 CT -->|Payload or provider response refused| X
 CS --> B2["completeSocialCallback checks candidate state and resolves the provider profile"]
 CT --> B2
 CH --> B2
 B2 -->|Refusal| X
 B2 --> D["Lock bound or associated account when present and consume state"]
 D -->|Confirm| E["Match pending subject; completeActivationByHash consumes email proof and confirms association"]
 D -->|Login| F{"Provider identity and signup result?"}
 D -->|Transaction refusal| X
 F -->|Confirmed and allowed| P
 F -->|Pending and inactive| V
 F -->|Missing or denied owner of existing relationship| X
 F -->|Matching address with no relationship| L["Return link_required without credential"]
 F -->|Closed signup| X
 F -->|Missing email or mapping or application policy| I["Commit continuation; managed session rebinds verifier"]
 I --> J["Host completeRegistration or auth.oauth.registration consumes continuation and checks stored profile and email"]
 J -->|Existing email found| LC["Commit continuation consumption; return link_required"]
 J -->|Refusal| X
 F -->|Direct creation| K["createAccount applies policy and mapping; creates account and relationship"]
 J --> K2["createAccount applies policy and mapping to continuation"]
 K2 -->|Duplicate creation collision| LR["Roll back continuation consumption; return link_required"]
 K2 -->|Refusal| X
 K2 -->|Unverified email| V
 K2 -->|Verified email| P
 K -->|Duplicate creation outcome| LD["Roll back callback state consumption; return link_required"]
 K -->|Refusal| X
 K -->|Unverified email| V["Commit pending outcome; send activation when emailVerification is enabled; return emailVerificationRequired"]
 K -->|Verified email| P["createHandoff stores challenge, association and revision"]
 E --> P
 P --> U["Commit; run applicable invitation follow-ups; return handoff"]
 U -->|Committed follow-up issue| Z["Report committed fault; managed callback, registration or token exchange returns 202 committed"]
 V -->|Committed follow-up issue| Z
 U --> H{"Who redeems?"}
 H -->|Host| HH["Host calls redeemHandoff with original verifier and guard"]
 H -->|Managed session| HS["finishHandoff redeems with saved verifier and guard.forRequest"]
 H -->|Managed access tokens| HT["Return code; auth.oauth.token receives code and original verifier"]
 HH --> W
 HS --> W
 HT --> W
 W["redeemSocialHandoff consumes code under account lock and checks verifier, access, revision and association"] -->|Refusal rolls back consumption| X
 W --> WC["Commit code consumption"]
 WC -->|Committed follow-up fault| Z
 WC --> G["establishCredential issues and rechecks account, revision and association"]
 G -->|Issuance fault| Q["Attempt applicable credential cleanup; restart with fresh state"]
 G --> O["Return service account, credential and provider; managed session status and account or managed token account and token"]
```

**Code references:** [social configuration requirements](../src/config_social_authentication.ts), [begin and confirmation](../src/social_identity.ts), [callback](../src/social_callback.ts), [registration continuation](../src/social_registration.ts), [account creation](../src/social_account_creation.ts), [handoff](../src/social_handoff.ts), [credential issuance](../src/credential_issuance.ts), [managed handlers](../src/http/social.ts), [session state](../src/http/social_session_state.ts), [activation](../src/activation_claim.ts), [managed error and committed response](../src/http/managed.ts)
