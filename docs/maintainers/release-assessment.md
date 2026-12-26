# Phase 1 and Phase 2 release assessment

This assessment maps the 25 Phase 1 acceptance scenarios to observable source tests and installed-consumer flows. The linked #49 technical walkthrough is the sole candidate-specific outcome recorded here; full release-matrix results belong in the final pull request check record. That record must name the reviewed source revision, immutable archive digest, runtime and package-manager versions, exact commands, and retained database/guard evidence.

The nine verification layers below retain Social integration as a Phase 1 exclusion. Seven separate cross-cutting Phase 2 gates and twelve detailed social scenarios appear below; none is counted among the 25 Phase 1 rows or records a release pass.

## Checklist

What to do with this assessment on a release candidate. One line per step; the link gives the
mapping to rerun.

1. Rerun the specs named for each layer and keep the output: [verification layers](#verification-layers).
2. Rerun the spec cited for each of the 25 Phase 1 scenarios; a missing or renamed test is a release blocker: [Phase 1 scenario traceability](#phase-1-scenario-traceability).
3. Rerun the seven Phase 2 gates and the twelve social scenarios: [cross-cutting gates](#phase-2-cross-cutting-gates) and [social-account assessment](#phase-2-social-account-assessment).
4. Check the migration names exported by `configure.ts` against the list here: [schema and migration traceability](#schema-and-migration-traceability).
5. Re-read the boundaries and confirm the candidate adds none: [supported boundaries and release limitations](#supported-boundaries-and-release-limitations).
6. Attach the exact-source and exact-archive results to the release pull request; this document records coverage, not outcomes: [release gate](release-gate.md).

## Reference

### Verification layers

| Layer                        | Evidence                                           |
| ---------------------------- | -------------------------------------------------- |
| Service behaviour            | [Coverage and limits](#service-behavior)           |
| HTTP contracts               | [Coverage and limits](#http-contracts)             |
| Database integration         | [Coverage and limits](#database-integration)       |
| Setup                        | [Coverage and limits](#setup)                      |
| Installed package            | [Coverage and limits](#installed-package)          |
| Authentication integration   | [Coverage and limits](#authentication-integration) |
| Social integration (Phase 2) | [Coverage and limits](#social-integration-phase-2) |
| Upgrade and customisation    | [Coverage and limits](#upgrade-and-customization)  |
| Notifications and adoption   | [Coverage and limits](#notifications-and-adoption) |

#### Service behavior

- **Observable source coverage:** `tests/registration.spec.ts` covers inactive registration, required field mapping, claimant password replacement, and bearer/session issuance around a claim. `tests/pending_email_state.spec.ts`, `tests/verification.spec.ts`, `tests/password_reset_request.spec.ts`, `tests/password_reset_redeem.spec.ts`, `tests/credentials_password_change.spec.ts`, `tests/credentials_profile.spec.ts`, `tests/credentials_email_change.spec.ts`, `tests/invitations_send.spec.ts`, `tests/invitations_inspection.spec.ts`, `tests/invitations_acceptance.spec.ts`, `tests/invitations_resend_revoke.spec.ts`, `tests/invitations_revoke.spec.ts`, `tests/transaction.spec.ts`, and `tests/maintenance.spec.ts` assert state changes, failures, and transaction boundaries.
- **Installed-candidate evidence:** The packed consumer runs a reference API integration through its application-owned controllers; it does not establish managed-route behaviour. The evidence record must include SQLite and PostgreSQL outcomes, the supported ID/table variants, rollback cases, and relevant concurrency tests; source-only passes do not substitute for these records.

#### HTTP contracts

- **Observable source coverage:** `tests/managed_http_signup.spec.ts`, `tests/managed_http_authentication.spec.ts`, `tests/managed_http_route_registration.spec.ts`, `tests/managed_http_proofs.spec.ts`, `tests/managed_http_write_responses.spec.ts`, and `tests/managed_http_live_account.spec.ts` cover validation, selected guards, status/body contracts, route exclusions and collisions, CSRF state, proof headers, and post-commit failures. `tests/managed_responses.spec.ts` covers stable public error mapping.
- **Installed-candidate evidence:** `examples/api/tests/functional/account_*.spec.ts`, `signup_safety.spec.ts`, `login_throttling.spec.ts` and `bearer_revocation.spec.ts` exercise the reference app's own controllers and routes, not `start/account_kit_routes.ts`. Verify generated managed endpoints separately with the packed procedure below and retain those HTTP results.

#### Database integration

- **Observable source coverage:** `tests/migrations.spec.ts`, `tests/transaction.spec.ts`, and the service suites cover constraints, rollback, locking. `tests/string_ids.spec.ts` covers string IDs; the consumer schema selector supports integer, string, and UUID IDs with a selected users table.
- **Installed-candidate evidence:** Run fresh installed consumers on SQLite and PostgreSQL with each supported ID type and custom table. Record applied migration names/counts, rollback outcomes, and concurrency outcomes.

#### Setup

- **Observable source coverage:** `tests/setup_apply.spec.ts`, `tests/setup_command.spec.ts`, `tests/setup_generated.spec.ts`, `tests/setup_inspection.spec.ts`, `tests/setup_dependency_prerequisites.spec.ts`, `tests/setup_session_prerequisites.spec.ts`, `tests/setup_mail_prerequisites.spec.ts`, `tests/setup_shield_prerequisites.spec.ts`, `tests/setup_prompt_values.spec.ts`, and `tests/test_packed_consumer.spec.ts` cover preview/apply, six pillars, repeated and interrupted setup, choices, parser prerequisites, source inspection, selected environment resolution, file ownership, route preflight, and secret-safe diagnostics. `tests/setup_inspection.spec.ts` — `database selection uses explicit values, dotenv, then literal default without guessing` and `mutated environment getter cannot certify database fallback`; `tests/setup_apply.spec.ts` — `plans and applies a stock schema-composed starter with inert routes until application revocation is verified` and `apply rejects a destination symlink before writing and preserves its target`; `tests/setup_model.spec.ts` — `every supported User inheritance form checks its final default table`, `direct Lucid models enforce the same physical id, decorator and runtime-hook boundary`, and `model import-map redirects block planning and apply before writes`; `tests/setup_generated.spec.ts` — `generated access and proof middleware run through AdonisJS lazy registration`; `tests/setup_config_diagnostics.spec.ts` — `CSRF prerequisites distinguish inert app bootstrap from active managed endpoint` and `session backend follows its proven factory instead of its selected alias`; `tests/setup_mail_prerequisites.spec.ts` — `unsafe Mail configuration blocks apply without writing files` cover fail-closed database, filesystem, session-factory, and selected Mail validation.
- **Installed-candidate evidence:** `bin/helpers/consumer/fresh.ts` `runFresh` runs the reference app's basic `ace configure`, restores its app-owned config, and runs its controllers. It does not invoke `account-kit:setup` or generated managed routes. Use the separate packed procedure below; do not infer managed onboarding from `runFresh`.

#### Installed package

- **Observable source coverage:** Public entry points and setup-only parser loading are covered by `tests/package_exports.spec.ts` and setup prerequisite tests. Service-only dependency boundaries are covered by the consumer harness.
- **Installed-candidate evidence:** `bin/helpers/consumer/service_only.ts` `runServiceOnly` installs without Auth, Session, Shield, Tuyau, Mail, or Ally, then typechecks, builds, and boots the compiled service. Run this on both databases from the immutable archive; runtime import checks alone are insufficient.

#### Authentication integration

- **Observable source coverage:** `tests/managed_guard.spec.ts`, `tests/managed_http_authentication.spec.ts`, `tests/managed_http_live_account.spec.ts`, and `tests/authentication.spec.ts` cover token/session guards, active-account checks, logout, revisions, cross-instance revocation, and races. `examples/api/tests/functional/session_guard_races.spec.ts` covers session CSRF, login, logout, old-cookie rejection and revocation on application-owned routes; `examples/api/tests/functional/session_guard_paused_races.spec.ts` covers password-reset and activation races against the real session guard.
- **Installed-candidate evidence:** The reference consumer exercises application-owned controllers. Separately run the packed managed-setup procedure for generated bearer and session endpoints on each database, including CSRF bootstrap, logout/replay, and inactive-account restrictions. Its in-memory session run does not establish production persistence or cross-instance session revocation; retain selected-store evidence for those claims.

#### Social integration (Phase 2)

- **Observable source coverage:** Excluded from the Phase 1 gate.
- **Installed-candidate evidence:** No social provider flow or real-provider readiness is claimed. The separately tracked Phase 2 scope remains open for its own deterministic fixtures and provider smoke evidence.

#### Upgrade and customization

- **Observable source coverage:** No upgrade path: the migration stubs create the final schema, and databases from unreleased builds are reset. `tests/setup_apply.spec.ts` covers named endpoint exclusion and application-owned replacement.
- **Installed-candidate evidence:** Add an upgrade consumer once a released baseline exists. Run the exact-candidate consumer on both databases with an application-owned endpoint replacement.

#### Notifications and adoption

- **Observable source coverage:** `tests/notifications.spec.ts` covers rendered message content, delivery queue behaviour, readiness classification, and post-commit delivery failures. `examples/api/tests/functional/signup_safety.spec.ts` covers committed signup recovery behaviour.
- **Installed-candidate evidence:** The [#49 technical evaluation](developer-evaluation.md) passed the four documented tasks against the pinned candidate. Local callback capture demonstrates proof inspection only, not recipient delivery. Human participation, novice usability, participant success measures, elapsed-time results, and recipient delivery remain unverified.

### Phase 1 scenario traceability

These are scenario-to-test mappings, not pass claims; the linked #49 technical walkthrough is the sole candidate-specific outcome recorded here. Other candidate-specific outcomes belong in the final pull request check record. The installed-consumer command must use the same immutable archive for every database, guard, and supported schema variant in the declared matrix.

#### Packed managed-setup procedure

The packed consumer harness is a reference integration, not managed onboarding: `runFresh` copies `examples/api`, runs the basic `ace configure`, and retains that app's controllers and routes. For actual managed setup, install the exact candidate archive into a clean minimal AdonisJS application and follow [the published setup procedure](../guide/setup.md#prove-revocation-before-route-activation), including its inert-bootstrap steps. Keep `authentication.applicationRouteRevocation` false for the first `account-kit:setup --apply`; that writes the generated account guard and access middleware plus an inert owned route mount, so it does not mount managed endpoints. Review and explicitly run migrations, attach the generated middleware to an application-owned protected route, and establish a credential through the generated guard adapter. Prove that this credential is initially allowed, then use the public revocation operation selected by the setup choices: change its password when `emailPasswordManagement` is enabled; request and complete a reset when only `passwordReset` is enabled; or restrict and restore the account through `authentication.changeRestriction` when authentication alone is enabled. The same original credential must be denied after the selected operation; for restriction changes, also prove a fresh credential succeeds after restoration. A denial without the preceding successful request does not prove revocation. For session guard setup while the mount is inert, provide an application-owned CSRF bootstrap using the maintained session controller and route registration; setup reports a managed CSRF endpoint only if that endpoint is enabled by the selected capabilities and active mount. Only after the required revocation check passes, set `applicationRouteRevocation` true and reapply to activate the generated mount. Then run `account-kit:setup --check --production`, boot the app, and exercise the generated routes over HTTP without reference flow controllers. `workflowVerified` remains false until those runtime workflows are checked. Retain the selected choices, both generated-file diffs, setup reports, migration output, both protected-route responses, bootstrap result where applicable, boot/route-graph result, and positive and negative managed HTTP responses with the archive identity in the final PR check record. Run this for the required database and guard combinations. `tests/setup_apply.spec.ts`, `tests/setup_command.spec.ts`, `tests/managed_http_route_registration.spec.ts`, and `tests/managed_http_authentication.spec.ts` provide source-level coverage; neither replaces this packed installed procedure.

| Acceptance scenario                            | Evidence                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------- |
| Service-only installation                      | [Coverage and limits](#service-only-installation)                      |
| Standard managed setup                         | [Coverage and limits](#standard-managed-setup)                         |
| Repeat and noninteractive setup                | [Coverage and limits](#repeat-and-noninteractive-setup)                |
| Disabled feature or route collision            | [Coverage and limits](#disabled-feature-or-route-collision)            |
| Registration and verification                  | [Coverage and limits](#registration-and-verification)                  |
| Known and unknown password-reset request       | [Coverage and limits](#known-and-unknown-password-reset-request)       |
| Reset races with credential change             | [Coverage and limits](#reset-races-with-credential-change)             |
| Session-based JSON client                      | [Coverage and limits](#session-based-json-client)                      |
| Bearer client                                  | [Coverage and limits](#bearer-client)                                  |
| Scanner follows email link                     | [Coverage and limits](#scanner-follows-email-link)                     |
| Mail delivery fails after commit               | [Coverage and limits](#mail-delivery-fails-after-commit)               |
| Existing application adopts selected endpoints | [Coverage and limits](#existing-application-adopts-selected-endpoints) |
| Authentication races with account change       | [Coverage and limits](#authentication-races-with-account-change)       |
| Login or registration CSRF                     | [Coverage and limits](#login-or-registration-csrf)                     |
| Insecure public production origin              | [Coverage and limits](#insecure-public-production-origin)              |
| Attacker-precreated unverified account         | [Coverage and limits](#attacker-precreated-unverified-account)         |
| Login capability retired                       | [Coverage and limits](#login-capability-retired)                       |
| Inviter loses access before acceptance         | [Coverage and limits](#inviter-loses-access-before-acceptance)         |
| Application changes account data directly      | [Coverage and limits](#application-changes-account-data-directly)      |
| Upgrade crosses runtime/schema versions        | [Coverage and limits](#upgrade-crosses-runtimeschema-versions)         |
| Delivery mode selected for production          | [Coverage and limits](#delivery-mode-selected-for-production)          |
| Maintained email rendered                      | [Coverage and limits](#maintained-email-rendered)                      |
| Representative developer completes tasks       | [Coverage and limits](#representative-developer-completes-tasks)       |
| Inactive-account email change                  | [Coverage and limits](#inactive-account-email-change)                  |
| Identity contract and creation states          | [Coverage and limits](#identity-contract-and-creation-states)          |

##### Service-only installation

- **Observable test and installed flow:** `bin/helpers/consumer/service_only.ts` `runServiceOnly` verifies backend-only packages are absent, then installs the archive, typechecks, builds, and boots the compiled service. Run on SQLite and PostgreSQL.

##### Standard managed setup

- **Observable test and installed flow:** `tests/setup_generated.spec.ts` — `assesses six pillars and previews every file without mutation` and `generated access and proof middleware run through AdonisJS lazy registration`; `tests/setup_command.spec.ts` — `built Ace command previews and applies packaged migration templates`; `tests/setup_apply.spec.ts` — `plans and applies a stock schema-composed starter with inert routes until application revocation is verified`; `tests/setup_config_diagnostics.spec.ts` — `CSRF prerequisites distinguish inert app bootstrap from active managed endpoint`. The packed `runFresh` flow configures and tests the reference app with its existing controllers and routes. It does not exercise the generated managed mount. Run the separate packed managed-setup procedure below in a clean minimal app and verify the generated endpoints over HTTP.

##### Repeat and noninteractive setup

- **Observable test and installed flow:** `tests/setup_command.spec.ts` — `noninteractive Ace preview and apply use the same choices without prompting`; `tests/setup_apply.spec.ts` — `replays an interrupted run and leaves application files untouched`; the installed harness repeats configure and asserts generated config, provider registration, and migrations remain unchanged.

##### Disabled feature or route collision

- **Observable test and installed flow:** `tests/setup_source_edits.spec.ts` — `service-only selection produces no managed route mount`, `setup preflight uses managed route overlap semantics and preserved constraints`; `tests/managed_http_route_registration.spec.ts` — `excludes a named route and rejects a second registration before mutating router`.

##### Registration and verification

- **Observable test and installed flow:** `tests/registration.spec.ts` — `normalizes email, maps only trusted fields, and creates an inactive password account`; `tests/lucid_adapter.spec.ts` — `creates an inactive account with a pending email and no local password`; `tests/verification.spec.ts` — `marks the current email verified and rejects a reused proof`. The reference HTTP workflow asserts inactive state, confirmation, and protected-route behaviour through application-owned controllers; the packed managed-setup procedure separately verifies generated endpoints.

##### Known and unknown password-reset request

- **Observable test and installed flow:** `tests/password_reset_request.spec.ts` — `unknown email returns void with no row or notification`; `tests/managed_http_write_responses.spec.ts` — `password-reset delivery failure retains its public acknowledgement and sanitized diagnostic`; `tests/notifications.spec.ts` — `Mail is queued after commit and its failure preserves the proof`.

##### Reset races with credential change

- **Observable test and installed flow:** `tests/password_reset_redeem.spec.ts` — `two independent reset transactions allow only one use`; `tests/authentication_credentials.spec.ts` — `a password reset after old-password verification invalidates provisional token issuance`, `a reset committed before login verification rejects the old password`; `examples/api/tests/functional/bearer_revocation.spec.ts` — `real token issuance cannot survive a reset committed on either side of creation`; the session consumer also runs `a committed reset rejects a login paused inside the real session guard`.

##### Session-based JSON client

- **Observable test and installed flow:** `tests/managed_guard.spec.ts` — `session login regenerates, captures revision, and current reads only authenticated state`; `tests/managed_http_authentication.spec.ts` — `session login fails closed without Shield CSRF state`; `examples/api/tests/functional/session_guard_races.spec.ts` — `session login needs CSRF, rotates the session, and logout rejects the old cookie`. The reference app checks its own session route and replay after logout; verify the generated session endpoints separately with the packed managed-setup procedure.

##### Bearer client

- **Observable test and installed flow:** `tests/managed_guard.spec.ts` — `token login returns only newly issued opaque token and revocation deletes only current token`; `examples/api/tests/functional/token_reference.spec.ts` — `bearer logout revokes only the current token and repeat is unauthenticated` and `a limited inactive token cannot reach a verified account route`. The reference app checks its application-owned route after revocation; verify the generated token endpoints separately with the packed managed-setup procedure.

##### Scanner follows email link

- **Observable test and installed flow:** `tests/verification.spec.ts` — `inspection checks current address and leaves live proof untouched`; `tests/invitations_inspection.spec.ts` — `inspect reveals only the live email, role and scope without consuming the token`; `tests/managed_http_proofs.spec.ts` — `POST proof inspection stays read-only, reads token from body, and sets both protective headers`. Managed HTTP tests repeat POST body inspection before one-use POST completion; generated managed endpoints require the separate packed managed-setup procedure.

##### Mail delivery fails after commit

- **Observable test and installed flow:** `tests/managed_http_write_responses.spec.ts` — `post-commit notification failure remains a successful write response` and `password-reset delivery failure retains its public acknowledgement and sanitized diagnostic`; `examples/api/tests/functional/signup_safety.spec.ts` — `committed signup delivery and observer failures return recovery guidance`. Assert committed account/proof state separately from delivery status.

##### Existing application adopts selected endpoints

- **Observable test and installed flow:** `tests/setup_apply.spec.ts` — `persisted named exclusion supports an application-owned replacement across preview, apply and check`; `tests/managed_guard.spec.ts` — `application-owned route middleware enforces the same account revision gate`; `examples/api/tests/functional/session_guard_races.spec.ts` — `password reset rejects pre-existing sessions on an application-owned route`. The reference fixture exercises its own routes and application-owned profile route; it does not exercise the generated managed route mount. Use the separate packed managed-setup procedure.

##### Authentication races with account change

- **Observable test and installed flow:** `tests/authentication_credentials.spec.ts` — `a credential change during provisional session establishment cannot return a usable session`, `a password reset after old-password verification invalidates provisional token issuance`, `restriction changes revoke old sessions across service instances`; `examples/api/tests/functional/session_guard_paused_races.spec.ts` — `fresh-password claim rejects a login paused inside the real session guard`; `examples/api/tests/functional/bearer_revocation.spec.ts` — `an in-flight bearer request is denied when its token is revoked after guard authentication`. Social, recent-authentication, and handoff proofs are Phase 2 or unsupported and are not claimed.

##### Login or registration CSRF

- **Observable test and installed flow:** `tests/managed_http_authentication.spec.ts` — `session login fails closed without Shield CSRF state`; `tests/setup_config_diagnostics.spec.ts` — `dynamic Shield CSRF requires a runtime check before session readiness`, `CSRF prerequisites distinguish inert app bootstrap from active managed endpoint`; `examples/api/tests/functional/session_guard_races.spec.ts` — `session login needs CSRF, rotates the session, and logout rejects the old cookie`. The reference session run exercises bootstrap and protected POSTs; when the managed mount is inert, the application must provide its own bootstrap route. Generated routes require the separate packed managed-setup procedure.

##### Insecure public production origin

- **Observable test and installed flow:** `tests/setup_validate.spec.ts` — `rejects insecure production origins without disclosing their values`; `tests/notifications_rendering.spec.ts` — `rejects untrusted and insecure action origins while preserving base paths`; `tests/setup_prompt_values.spec.ts` verifies the conventional `ACCOUNT_KIT_FRONTEND_URL` reference and explicit custom-name selection. A passing static check does not prove the deployment proxy or configured destination is live.

##### Attacker-precreated unverified account

- **Observable test and installed flow:** `tests/registration_claim.spec.ts` — `a claimant replaces the precreator password before activation and revokes earlier credentials`, `bearer login is limited, and claiming revokes both existing and in-flight tokens`, `session issuance after claim rejects the old password and earlier session revision`; `examples/api/tests/functional/signup_safety.spec.ts` — `signup issues a limited bearer token and fresh-password claim revokes it`; `examples/api/tests/functional/session_guard_paused_races.spec.ts` — `fresh-password claim rejects a login paused inside the real session guard`. These assert the old credential cannot authenticate after the legitimate claim, including in-flight issuance.

##### Login capability retired

- **Observable test and installed flow:** `tests/setup_social.spec.ts` — `retirement uses a DB-derived count and a declared maintenance window`; `tests/setup_command.spec.ts` — `Ace reconfiguration obtains its retirement count before writing and fails closed on affected accounts`, `Ace retirement fails closed when its read-only inventory cannot query`, and `Ace retirement applies after a zero-impact inventory in a maintenance window`. `docs/guide/how-setup-works.md` requires affected accounts to move to a confirmed alternative before removal; the point-in-time scan and maintenance assertion do not stop concurrent writes.

##### Inviter loses access before acceptance

- **Observable test and installed flow:** `tests/invitations_resend_revoke.spec.ts` — `resend requires exact manage and current stored-role grant before any rotation` proves management permission is rechecked. `examples/api/tests/functional/release_scenarios.spec.ts` — `a recipient can accept after the inviter loses issuance permission` proves the documented policy: send permission is checked at issuance, later management is denied, but acceptance of the already-issued live recipient token does not recheck the inviter.

##### Application changes account data directly

- **Observable test and installed flow:** `tests/managed_guard.spec.ts` — `application-owned route middleware enforces the same account revision gate`; credential mutation tests cover writes made through package operations and their revocation hooks. Direct database writes bypass those hooks and are outside the supported revocation guarantee unless the application adds its own reconciliation.

##### Upgrade crosses runtime/schema versions

- **Observable test and installed flow:** Not applicable before the first release: the migration stubs create the final schema and no released baseline exists. Verify only the declared maintenance-window sequence; no mixed-version overlap is claimed.

##### Delivery mode selected for production

- **Observable test and installed flow:** `tests/notifications_rendering.spec.ts` — `readiness distinguishes durable declarations, best effort and unsafe production setup`; `tests/setup_config_diagnostics.spec.ts` — `maintained mail needs explicit deployment configuration and cannot claim durable delivery`. Durable classification requires an application-owned outbox/worker and verified retry path; it is recommended, not required by D10.

##### Maintained email rendered

- **Observable test and installed flow:** `tests/notifications_rendering.spec.ts` — `renders equivalent safe HTML and text for every action and security notice` asserts text/HTML content, action-link labels, escaping, and semantic container/heading markup; `tests/notifications_rendering.spec.ts` — `maintained action emails keep brand, instructions, and link in reading order` asserts the reading order for every maintained action email.

##### Representative developer completes tasks

- **Observable test and installed flow:** The [#49 technical evaluation](developer-evaluation.md) records all four approved fallback tasks as passed using published documentation. This technical walkthrough is not human-participant evidence and establishes no usability, participant success, or time result.

##### Inactive-account email change

- **Observable test and installed flow:** `tests/credentials_email_change.spec.ts` — `inactive address replacement requires activation and a fresh password`; `tests/pending_email_state.spec.ts` — `inactive email change updates both addresses and supersedes the old proof` and `cancelling a pending change invalidates its proof while retaining the confirmed email`; `examples/api/tests/functional/token_reference.spec.ts` — `an inactive email correction succeeds while revoking the old bearer credential`.

##### Identity contract and creation states

- **Observable test and installed flow:** `tests/lucid_adapter.spec.ts` — `creates an inactive account with a pending email and no local password`; `tests/string_ids.spec.ts` — `account workflows support string user IDs with matching application-owned foreign keys`; `tests/setup_model.spec.ts` — `direct Lucid models enforce the same physical id, decorator and runtime-hook boundary` and `model import-map redirects block planning and apply before writes`. `bin/test_consumer.ts` selects integer, string, or UUID IDs and a custom table for reference-consumer runs; the final matrix must execute each supported type on SQLite and PostgreSQL, with separate packed managed-setup evidence.

### Phase 2 cross-cutting gates

These seven checks apply across the social endpoints and service lifecycle. They are separate from the twelve detailed Phase 2 acceptance scenarios below and do not change the 25 Phase 1 mappings. The named tests show deterministic coverage to rerun on the final integrated candidate; no row records a final pass.

| Cross-cutting gate                      | Evidence                                                        |
| --------------------------------------- | --------------------------------------------------------------- |
| Optional installation boundary          | [Coverage and limits](#optional-installation-boundary)          |
| Selected provider setup                 | [Coverage and limits](#selected-provider-setup)                 |
| Session browser flow                    | [Coverage and limits](#session-browser-flow)                    |
| Token client flow                       | [Coverage and limits](#token-client-flow)                       |
| Application-owned reference integration | [Coverage and limits](#application-owned-reference-integration) |
| Identity persistence and migration      | [Coverage and limits](#identity-persistence-and-migration)      |
| Provider and deployment readiness       | [Coverage and limits](#provider-and-deployment-readiness)       |

#### Optional installation boundary

- **Deterministic coverage to rerun:** `tests/package_exports.spec.ts` and `tests/setup_dependency_prerequisites.spec.ts` check optional entry points and setup-only parser loading; the packed service-only consumer checks absence of backend-only dependencies.
- **Final evidence still needed:** Install, typecheck, build, and boot the exact archive without Ally, Auth, Mail, or HTTP dependencies.

#### Selected provider setup

- **Deterministic coverage to rerun:** `tests/setup_social.spec.ts` and `tests/setup_apply.spec.ts` cover unique Google/GitHub selection, credential environment references, callback URLs, Ally range, named social routes, exclusions, and retirement gates.
- **Final evidence still needed:** Exercise preview, apply, check, actual booted provider-policy drift, and the issue 46 inert-to-active mount with application-route revocation false and true.

#### Session browser flow

- **Deterministic coverage to rerun:** `tests/managed_social_http.spec.ts` covers callback state, actor binding, code validation, server-held verifier, and selected route dispatch.
- **Final evidence still needed:** Exercise the installed session guard with Shield CSRF bootstrap, exact callback origin, server-side session persistence, and logout/replay.

#### Token client flow

- **Deterministic coverage to rerun:** `tests/social_identity_continuation.spec.ts`, `tests/social_identity_reauth.spec.ts`, `tests/social_identity_unlink.spec.ts`, and `tests/social_identity_link.spec.ts` cover one-use PKCE and revision invalidation; `examples/api/tests/functional/social_reference.spec.ts` covers one exchange and actor-bound linking.
- **Final evidence still needed:** Exercise the packed token guard with authenticated callback forwarding, one-use exchange, wrong verifier, expiry, account change, and provider disablement.

#### Application-owned reference integration

- **Deterministic coverage to rerun:** `examples/api/tests/functional/social_reference.spec.ts` and `examples/api/tests/unit/social_ally_adapter.spec.ts` exercise split controllers and request-scoped Ally fixtures.
- **Final evidence still needed:** Check source and installed routes for correct activation link, error envelope, reset path, and wrong-actor rejection; fixture responses are not live-provider responses.

#### Identity persistence and migration

- **Deterministic coverage to rerun:** `tests/social_identity_services.spec.ts`, `tests/social_identity_post_commit_races.spec.ts`, `tests/social_identity_continuation.spec.ts`, `tests/social_retirement.spec.ts`, `tests/migrations.spec.ts`, and `tests/string_ids.spec.ts` cover associations, inventory, schema, and supported identifiers.
- **Final evidence still needed:** Run fresh and upgrade migrations, rollback and race checks on SQLite and PostgreSQL for supported integer, string, UUID and custom-table variants.

#### Provider and deployment readiness

- **Deterministic coverage to rerun:** `tests/ally_social_provider.spec.ts` checks Ally response mapping; setup and managed route tests check configured boundaries.
- **Final evidence still needed:** Record separate Google and GitHub console registrations and private-account success, denial, email-state, linking, and failure runs, plus throttles, storage, mail, secrets, and maintenance procedure. No such live run is established here.

### Phase 2 social-account assessment

Phase 2 covers the approved Google and GitHub provider set and the social-account lifecycle. The evidence below identifies deterministic source, HTTP, setup and reference fixtures available during implementation. It is **provisional evidence**, not a result for the final integrated package. The final source head, packed artefact, installed-consumer runs, complete PostgreSQL matrix, provider-console checks and release decision remain pending. The Phase 1 Social integration exclusion remains in its original verification layer. Its final replacement is conditional on exact-candidate verification.

The issue's acceptance table contains twelve Phase 2 scenarios. The names below are reproduced from that table; no scenario is inferred from a test name. Test paths identify coverage to rerun on the final candidate, not a claim that the final candidate has passed.

| Phase 2 acceptance scenario                 | Evidence                                                            |
| ------------------------------------------- | ------------------------------------------------------------------- |
| Matching-email social callback              | [Coverage and limits](#matching-email-social-callback)              |
| Missing or changed provider email           | [Coverage and limits](#missing-or-changed-provider-email)           |
| Replayed or crossed social transaction      | [Coverage and limits](#replayed-or-crossed-social-transaction)      |
| Concurrent removal of login methods         | [Coverage and limits](#concurrent-removal-of-login-methods)         |
| Social-only sensitive action                | [Coverage and limits](#social-only-sensitive-action)                |
| Provider identity linked to another account | [Coverage and limits](#provider-identity-linked-to-another-account) |
| Required social-registration fields missing | [Coverage and limits](#required-social-registration-fields-missing) |
| Provider email assertion evaluated          | [Coverage and limits](#provider-email-assertion-evaluated)          |
| Social invitation in closed registration    | [Coverage and limits](#social-invitation-in-closed-registration)    |
| Identity relationship notice selected       | [Coverage and limits](#identity-relationship-notice-selected)       |
| Social-only first password                  | [Coverage and limits](#social-only-first-password)                  |
| Token-client social handoff                 | [Coverage and limits](#token-client-social-handoff)                 |

#### Matching-email social callback

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_services.spec.ts`: “does not merge a verified provider email with an existing local account”; `tests/social_identity_continuation.spec.ts`: “inventory excludes pending associations and collected existing email requires linking” `examples/api/tests/functional/social_reference_policy.spec.ts`: “matching email requires linking proof and never signs into that account”
- **Remaining boundary:** Verify both providers' actual callback behaviour with private test identities; matching email must return `link_required` without a credential.

#### Missing or changed provider email

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_services.spec.ts`: “resolves an existing provider subject even after its email changes”; `tests/social_identity_link.spec.ts`: “quarantines unverified bootstrap identity and removes it on email claim”; `tests/social_identity_continuation.spec.ts`: “joint email proof and fresh provider callback confirms a passwordless account”; `tests/social_identity_continuation.spec.ts`: “wrong provider subject cannot complete joint email confirmation” Reference HTTP fixture: “missing provider email stays inactive until local proof and fresh provider confirmation”
- **Remaining boundary:** Verify missing/private and changed email through real provider accounts; confirm the stable provider subject remains authoritative and unsupported verification does not activate an account.

#### Replayed or crossed social transaction

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_services.spec.ts`: “consumes the callback state once and rejects an intent swap”; `tests/social_identity_link.spec.ts`: “keeps a link proof bound to state without exposing it to the provider callback”; “rejects proof replay and wrong purpose”; `tests/social_identity_continuation.spec.ts`: “provider failure and expired state have recoverable generic failures” `tests/managed_social_http.spec.ts`: callback provider mismatch, missing/empty/non-string codes rejected before Ally, server-held verifier and bounded/pruned abandoned states. `examples/api/tests/unit/social_ally_adapter.spec.ts` checks a crossed callback path; `examples/api/tests/functional/social_reference_policy.spec.ts` checks the generic persistence-failure envelope and correlation ID.
- **Remaining boundary:** Exercise actual redirect, denial, expiry, callback error and replay with exact registered callback origins; no provider state or actor check may be bypassed by a route.

#### Concurrent removal of login methods

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_continuation.spec.ts`: “fresh provider proof cannot remove a social-only account’s final login method”; `tests/social_identity_policy_races.spec.ts`: “one of two last-method unlink attempts succeeds and a confirmed method remains”; `tests/social_identity_unlink.spec.ts`: “a disabled provider is not a remaining login method” `tests/social_retirement.spec.ts` covers configured string IDs and excludes pending identities. A deliberate removal of the current-provider intersection guard made the retirement regression fail, and restoring it made it pass.
- **Remaining boundary:** Rerun the race and retirement tests on SQLite and PostgreSQL. Inventory must count only confirmed identities for providers currently enabled, and compare separately with the proposed remaining methods; a failed/unsupported inventory blocks the change.

#### Social-only sensitive action

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_reauth.spec.ts`, `tests/social_identity_unlink.spec.ts`, `tests/social_identity_link.spec.ts`, `tests/social_identity_continuation.spec.ts`, `tests/social_identity_policy_races.spec.ts`: standard Ally reauthentication rejection and bounded trusted freshness; single-use purpose-bound email/password proofs; revision invalidation; unlink/relink invalidation; password-account current-password enforcement. `tests/managed_social_http.spec.ts` covers selected-guard actor forwarding. Setup tests require the password-reset fallback when standard social providers are selected.
- **Remaining boundary:** Standard Google/GitHub Ally callbacks cannot attest fresh credential entry: `begin({ intent: 'reauth' })` fails with `E_ACCOUNT_KIT_SOCIAL_PROOF_INVALID` before redirect. A separately maintained trusted adapter may return verified subject plus strict UTC `authenticatedAt`, checked against the state transaction, account, purpose and freshness window. Callback arrival, OAuth code, request data, `prompt`, and ID-token `iat` cannot supply that assurance. With standard adapters, D14 password reset establishes a first password, followed by password login and password re-entry for sensitive proof; an existing password still requires current-password evidence where the operation demands it. No provider-only fresh-auth support is claimed for standard adapters.

#### Provider identity linked to another account

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_post_commit_races.spec.ts`: “concurrent links of one provider subject attach to exactly one account”; `tests/social_identity_continuation.spec.ts`: “competing registration continuations report identity conflict or linking”; “wrong provider subject cannot complete joint email confirmation”
- **Remaining boundary:** Rerun under PostgreSQL contention with integer, string and UUID/custom-table fixture variants where supported; neither account may change on conflict and no transfer is permitted.

#### Required social-registration fields missing

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_continuation.spec.ts`: “application admission and required field mapping run only in trusted completion” `tests/setup_validate.spec.ts`, `tests/setup_generated.spec.ts`, and `tests/setup_social.spec.ts`: explicit additional registration fields, selected social callback origins and dependency checks; managed application admission is excluded without a trusted server callback.
- **Remaining boundary:** Validate installed application rules and real VineJS request boundary on the final consumer. Request data cannot supply a trusted admission callback; unsupported selection must be diagnosed before any partially activated account is created.

#### Provider email assertion evaluated

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/ally_social_provider.spec.ts` maps Ally verified, unverified and unsupported states without retaining tokens. `tests/social_identity_link.spec.ts`, `tests/social_identity_continuation.spec.ts`, `tests/social_identity_post_commit_races.spec.ts` cover inactive unverified bootstrap, joint confirmation, pending exclusion, and confirmed-address-only notices.
- **Remaining boundary:** Verify the configured provider-specific trust rule with real Google/GitHub responses. Only supported verified assertions may establish local verification; ONB-25 access policy applies to social users. A fixture cannot certify provider claims.

#### Social invitation in closed registration

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_policy_races.spec.ts`: “closed registration rejects a new subject but keeps a confirmed linked subject usable” A new social account with a verified matching email accepts a pending invitation (`tests/invitation_match.spec.ts`); closed registration still refuses a new subject without one.
- **Remaining boundary:** Installed setup must surface the unsupported combination. Exercise closed registration with a real provider test identity; do not imply an invitation authorises social creation or automatic merge.

#### Identity relationship notice selected

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_post_commit_races.spec.ts`: “link notice failure happens after the association commits”; `tests/social_identity_unlink.spec.ts`: “unlink notice failure occurs after relationship removal”; `tests/social_identity_link.spec.ts`: “an unconfirmed account cannot start a provider link”, which replaced the earlier no-notice test when unconfirmed accounts lost the ability to link; `tests/managed_social_http.spec.ts` and mounted managed route tests cover committed-success handling; mutating GET callback uses a typed 202 `{ committed: true }` when post-commit delivery fails.
- **Remaining boundary:** Configure a production transport and a confirmed-address delivery callback. Fixture post-commit behaviour does not establish deliverability or retry operations. Avoid returning a failed mutation after its association committed.

#### Social-only first password

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_post_commit_races.spec.ts`: “first password reset keeps confirmed provider and invalidates recent proof”; `tests/social_identity_reauth.spec.ts`: “provider proof establishes a first password and never substitutes for a password account” Setup diagnostics block standard social selection without password reset.
- **Remaining boundary:** Exercise the full D14 reset-token, first-password, password-login and password-reentry path in the installed application; reset does not unlink the confirmed provider. Recovery delivery and abuse controls require deployment configuration.

#### Token-client social handoff

- **Existing deterministic evidence to rerun on the integrated candidate:** `tests/social_identity_handoff.spec.ts`: “PKCE handoff issues one guard credential and rejects replay or a wrong verifier”; “an unlinked association cannot redeem its earlier handoff”; “unlink during handoff credential issuance terminates the provisional credential”; “credential revision invalidates an already issued handoff” `tests/managed_social_http.spec.ts` checks token redemption and trusted provider hint; reference HTTP fixture covers verified creation and one exchange.
- **Remaining boundary:** Run a packed token consumer through one-use exchange, wrong verifier, expiry, actor/client mismatch, changed account and provider disablement. Token clients forward provider code/state through authenticated POST when linking; a session callback redeems with the verifier held in server-side session. No reusable credential belongs in a redirect URL.

#### Phase 2 release evidence and boundaries

The managed surface has named social route inventory and exclusions (`tests/managed_routes.spec.ts`); the optional methods endpoint reports enabled methods and a visitor-local allowlisted last-used hint only after credential establishment (`tests/managed_social_http.spec.ts` and reference HTTP fixtures). The hint carries no account identifier and grants no authority. Route-specific validation, selected guard evidence, CSRF where applicable, no-store/no-referrer proof headers, typed success and post-commit response handling require an installed HTTP rerun. The social response extension boundary is documented: social account responses use the service's safe account shape rather than the password route's application `representAccount` extension. Real VineJS boundary coverage remains an optional focused test; service tests alone do not prove its behaviour.

Pillar-five setup evidence to rerun includes `tests/setup_social.spec.ts`, `tests/setup_apply.spec.ts`, and `tests/setup_command.spec.ts` for provider selection and deduplication, exact callback URL and environment references, missing password-reset fallback, supported Ally version, installed dependencies, persisted named route exclusions, preview/apply/check replay, and fail-closed retirement inventory. D18 requires a read-only count before config writes, zero affected accounts, and a declared maintenance window; pending associations never count as usable. The private integration has a regression for persisted Google-only choices against a booted Google-and-GitHub policy: the booted provider set triggers the inventory even when saved choices appear unchanged. Rerun it on the accepted final parent. Do not infer a password column; use the configured account adapter and user table/identifier shape.

The reference integration has request-scoped Ally adapter fixtures, session-held PKCE verifier, token-client POST callback forwarding, and visitor-hint examples. Those fixtures use simulated provider responses. They do not verify live Google/GitHub identity, denial, email visibility, provider-console configuration or production callback deployment. Application-mode social registration requires a trusted server admission hook; a verified matching social email accepts a pending invitation. Provider-only sensitive reauthentication is unavailable with the maintained standard adapters. A custom adapter's freshness contract needs separate assurance and testing before an application enables that path.

**Final candidate evidence to attach before a Phase 2 release decision:** record the exact integrated source and packed artefact outside this document; Node 24 results for `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm quick:test`, `pnpm test:pg`, `pnpm test:built-exports`, and both SQLite/PostgreSQL `pnpm test:consumer` runs; installed session and token guard routes; fresh migrations for integer, string and UUID/custom-table shapes; the setup preview/apply/check and D18 zero/positive/error paths; and the independent final review after all corrections. Attach the meaningful guard-removal failure and restored pass for account/intent state, proof consumption, last-method/race checks, handoff issuance and retirement intersection, identifying which exact final candidate each run covered. Historical implementation runs do not satisfy this final matrix.

**Manual deployment boundary:** with private test accounts and exact console callback registrations, record separate Google and GitHub runs for success, denial, absent/private/changed email, verified assertion, matching-email linking, linked sign-in, state/callback mismatch, expiry, handoff replay, unlink, closed registration and D14 password recovery. Record any provider behaviour that cannot be reproduced, instead of marking it passed. Inspect session storage, callback origins, cookie/security settings, CSRF, throttles, mail delivery, secret references, migration and maintenance-window procedure. No live-provider run, human usability outcome, elapsed-time target, or external certification is established by the deterministic fixtures above. Phase 2 release approval remains pending these recorded results and the final integrated review.

### Schema and migration traceability

`configure.ts` exports twelve package migration names: `add_account_columns_to_users`, `create_password_reset_tokens`, `create_email_verification_tokens`, `create_account_invitations`, `create_account_transaction_lock`, `create_social_identities`, `create_social_transactions`, `create_social_sensitive_proofs`, `create_social_handoff_codes`, `create_login_link_tokens`, `create_account_sessions`, and `add_scope_to_account_invitations`. Each creates the final schema of one table or adds the package columns to the users table, except `add_scope_to_account_invitations`, which adds the `scope` column and replaces the `email` unique index with an `email` and `scope` one; none drops a column, renames or copies data. `src/setup/plan.ts` plans the full migration chain from that list regardless of whether social is selected. The installed evidence record must list generated and applied migrations for each required fresh case. `docs/guide/usage.md` intentionally refers to “the package migration files” without a stale count.

### Supported boundaries and release limitations

- D10: notification work occurs after commit through `sendLater`; default delivery is best effort. The package ships no queue or outbox. Durable delivery is application-owned, recommended rather than required, and only supported as a readiness claim after the worker, retry, and outbox path is verified.
- D17: distribution is planned for `adonisjs-account-kit`, MIT, AdonisJS 7 and Node 24 or later, with first publication planned for `0.1.0`. This assessment is not publication approval.
- D22: deploy in a maintenance window: stop old instances, run migrations, then start new instances. Mixed-version overlap is unsupported. Migration rollback is supported only before the new version writes data.
- Setup requires an explicitly installed TypeScript parser supported by the package (`5.9.3+` within major 5 or `6.0.3+` within major 6). The parser is loaded for setup only. Setup inspects syntax and the selected environment values without executing application code. Unsupported dynamic expressions or indirect factories require manual reconciliation and runtime verification.
- Automatic Lucid model inspection is limited to a contained `#models/user` mapping to a direct native `BaseModel` class or the stock `UserSchema`/`withAuthFinder` composition. The effective class must expose exactly one physical `id` primary column with the chosen TypeScript identifier type; supported package aliases must resolve to the inspected files. `tests/setup_model.spec.ts` — `every supported User inheritance form checks its final default table` proves that the supported inheritance paths use the final class's default table and accept a custom selected table when it is explicitly declared; a renamed model must declare the matching table. The stock composition path follows imported base/schema and kernel/router service origin information only where the setup inspector can prove those bindings; arbitrary mixins, constructors, custom class decorators, decorated accessors, runtime metadata hooks, linked schema leaves, and other dynamic class initialisation require manual reconciliation before migrations can be generated. Static inspection does not prove the final model behaviour at boot.
- Setup resolves the selected `DB_CONNECTION` and session selector using process environment and AdonisJS environment-file precedence. It reads only the named values and blocks apply when the selected database or session store is ambiguous, unresolved, linked, or unsupported; an unknown database is an error, not a request for post-apply verification. It does not run migrations or establish that a live external database or deployment environment is available.
- Managed sessions are automatically wrapped only when setup can prove the actual imported native factory behind the selected session entry; it follows that factory rather than trusting the store alias string by itself. The source test demonstrates this boundary: an alias named `cookie` backed by the database factory is accepted, while an alias named `database` backed by the cookie factory is rejected. Cookie-backed sessions cannot provide server-side revocation; production memory storage cannot satisfy persistent-session claims. Custom or dynamic session configuration requires an application-owned wrapper and a truthful verifier for the selected server-side store and central destroy/revocation behaviour. Verify middleware order and logout replay after application boot.
- `ACCOUNT_KIT_FRONTEND_URL` is the conventional trusted frontend-origin variable; setup may be given another selected variable name. Production backend and frontend origins require trusted HTTPS. Static checks cannot establish proxy behaviour or arbitrary runtime configuration.
- Presence of callback files does not prove callback contracts or delivery. `policy.callbacks`, `mail.callbacks`, `externalConfigured`, `workflowVerified`, `migrationsApplied`, and `productionReady` are distinct evidence states. Do not turn unknown into pass: static `configurationValid` does not prove the registered route graph, callback behaviour, real mail transport, applied migrations, or production readiness.
- Maintained Mail inspection blocks unsupported outer configuration and selectors, detected mutation of inspected Mail or environment bindings, missing selected mailers, and plainly non-callable providers before apply writes files. An opaque custom factory requires manual verification, and even a recognised native transport remains unverified until its selected configuration and delivery are checked. Static Mail inspection never establishes recipient delivery.
- Setup's lock coordinates setup runs in one workspace, not arbitrary editors or processes. Retirement inventory is point-in-time: it reads password state through the configured adapter and, for Phase 2 social changes, confirmed identities for providers enabled by the booted policy. It requires the declared maintenance window even when impact is zero.
- Application-owned routes must use the selected account-access middleware when they need account-revision or restriction checks. Excluded or replaced routes remain responsible for input validation, response mapping, authentication, CSRF, and access policy. Direct account writes can bypass package revocation hooks.
- Social identity is Phase 2 and excluded from these Phase 1 gates. `approved-pending` is not an implemented or verified provider flow.
- The [#49 technical evaluation](developer-evaluation.md) is this run's D23 fallback evidence. It records four documentation-guided task passes and the setup-origin and static migration-status observations. Local callback capture is not recipient delivery. Human participation, novice usability, participant success measures, elapsed-time results, PostgreSQL evaluation, and recipient delivery remain unverified.

The final PR must attach exact-source and exact-archive check results after source review and the required database/guard matrix complete. Until then, this document defines coverage and limits only; it makes no release-readiness claim.
