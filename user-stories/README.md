# User story catalogue

This catalogue covers 62 Account Kit stories at reviewed main revision [`ef283818fdfb1878cfb7ff99d005ef6b07963d53`](https://github.com/Kevinjohn/oss-adonisjs-account-kit/tree/ef283818fdfb1878cfb7ff99d005ef6b07963d53). The latest pre-release at this baseline is [v0.18.2](https://github.com/Kevinjohn/oss-adonisjs-account-kit/releases/tag/v0.18.2). `Current` describes availability in the reviewed source under the stated conditions. Application-owned screens, routes and policies depend on the host integration.

The previous reviewed source pin was `7aa26ec3556591e549cdaf00156efff9a85ee319`; the `95edcb456ee3b58830dcca16a4839dca5a697fc9` pin in [PR #1306](https://github.com/Kevinjohn/oss-adonisjs-account-kit/pull/1306) was the earlier source review carried into that catalogue update. This refresh reconciles all 62 existing stories through the current pin, including scoped invitation inspection/resend/revocation, invitation and social-signup lock ordering, managed registration behavior, setup and migration flows, password screening, and committed-failure responses. The previous full catalogue reconciliation covered `2a579e29e79651cccca3473a15bc959a1db8af1a` in [PR #1299](https://github.com/Kevinjohn/oss-adonisjs-account-kit/pull/1299).

[Find a story by managed HTTP path, public import or Ace command](PATHS.md).

## Index

| Story                                                             | Action                                           | Status                                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| [US-ACCOUNT-01](US-ACCOUNT-01-recover-password.md)                | Request and complete password recovery           | Current when `passwordReset` is enabled                                                                 |
| [US-ACCOUNT-02](US-ACCOUNT-02-create-and-verify-account.md)       | Register an account                              | Current when `registration` is enabled and its availability allows signup                               |
| [US-ACCOUNT-03](US-ACCOUNT-03-sign-in.md)                         | Sign in with configured credentials              | Current                                                                                                 |
| [US-ACCOUNT-04](US-ACCOUNT-04-sign-out.md)                        | Sign out the current credential                  | Current                                                                                                 |
| [US-ACCOUNT-05](US-ACCOUNT-05-change-password.md)                 | Change the current password                      | Current when `emailPasswordManagement` is enabled                                                       |
| [US-ACCOUNT-06](US-ACCOUNT-06-change-email.md)                    | Change and confirm the account email             | Current when `emailPasswordManagement` is enabled                                                       |
| [US-ACCOUNT-07](US-ACCOUNT-07-update-profile.md)                  | Update configured profile fields                 | Current when `emailPasswordManagement` is enabled                                                       |
| [US-ACCOUNT-08](US-ACCOUNT-08-send-invitation.md)                 | Invite a person to the application               | Current when the host explicitly enables the opt-in `invitations` capability                            |
| [US-ACCOUNT-09](US-ACCOUNT-09-accept-invitation.md)               | Accept an invitation                             | Current when the host explicitly enables the opt-in `invitations` capability                            |
| [US-ACCOUNT-10](US-ACCOUNT-10-list-invitations.md)                | Review invitations                               | Current when the host explicitly enables the opt-in `invitations` capability                            |
| [US-ACCOUNT-11](US-ACCOUNT-11-resend-invitation.md)               | Resend an invitation                             | Current when the host explicitly enables the opt-in `invitations` capability                            |
| [US-ACCOUNT-12](US-ACCOUNT-12-revoke-invitation.md)               | Revoke an invitation                             | Current when the host explicitly enables the opt-in `invitations` capability                            |
| [US-ACCOUNT-13](US-ACCOUNT-13-magic-link.md)                      | Sign in with an email link                       | Current when `magicLinkLogin` is enabled                                                                |
| [US-ACCOUNT-14](US-ACCOUNT-14-list-signed-in-devices.md)          | Review signed-in devices                         | Current when `sessionManagement` is enabled and `authentication` is configured                          |
| [US-ACCOUNT-15](US-ACCOUNT-15-revoke-device.md)                   | Sign out a selected device                       | Current when `sessionManagement` is enabled and `authentication` is configured                          |
| [US-ACCOUNT-16](US-ACCOUNT-16-revoke-other-devices.md)            | Sign out other devices                           | Current when `sessionManagement` is enabled and `authentication` is configured                          |
| [US-ACCOUNT-17](US-ACCOUNT-17-revoke-all-devices.md)              | Sign out everywhere                              | Current when `sessionManagement` is enabled and `authentication` is configured                          |
| [US-ACCOUNT-18](US-ACCOUNT-18-export-account.md)                  | Export account data                              | Current when `dataExport` is enabled                                                                    |
| [US-ACCOUNT-19](US-ACCOUNT-19-delete-account.md)                  | Delete an account                                | Current when `accountDeletion` is enabled                                                               |
| [US-ACCOUNT-20](US-ACCOUNT-20-social-sign-in.md)                  | Sign in with a social provider                   | Current when `socialAuthentication` is enabled with a configured provider                               |
| [US-ACCOUNT-21](US-ACCOUNT-21-link-social-identity.md)            | Link a social identity                           | Current when `socialAuthentication` is enabled                                                          |
| [US-ACCOUNT-22](US-ACCOUNT-22-unlink-social-identity.md)          | Unlink a social identity                         | Current when `socialAuthentication` is enabled                                                          |
| [US-ACCOUNT-23](US-ACCOUNT-23-prove-social-action.md)             | Prove a recent social action                     | Current when `socialAuthentication` is enabled                                                          |
| [US-ACCOUNT-29](US-ACCOUNT-29-mount-managed-routes.md)            | Mount selected managed JSON routes               | Current when the application explicitly calls route registration                                        |
| [US-ACCOUNT-30](US-ACCOUNT-30-generate-openapi.md)                | Generate an OpenAPI document for mounted routes  | Operator                                                                                                |
| [US-ACCOUNT-31](US-ACCOUNT-31-configure-account-kit.md)           | Preview and apply Account Kit setup              | Operator                                                                                                |
| [US-ACCOUNT-32](US-ACCOUNT-32-diagnose-account-kit.md)            | Diagnose Account Kit configuration               | Operator                                                                                                |
| [US-ACCOUNT-33](US-ACCOUNT-33-prune-expired-records.md)           | Prune expired records                            | Operator                                                                                                |
| [US-ACCOUNT-34](US-ACCOUNT-34-choose-user-adapter.md)             | Integrate an application user model              | Current                                                                                                 |
| [US-ACCOUNT-35](US-ACCOUNT-35-configure-notifications.md)         | Deliver account notifications                    | Current                                                                                                 |
| [US-ACCOUNT-36](US-ACCOUNT-36-use-operator-account-commands.md)   | Issue an invitation from the shell               | Operator                                                                                                |
| [US-ACCOUNT-37](US-ACCOUNT-37-resend-verification.md)             | Resend email verification                        | Current when `emailVerification` is enabled                                                             |
| [US-ACCOUNT-38](US-ACCOUNT-38-complete-email-verification.md)     | Confirm an email address                         | Current when `emailVerification` is enabled                                                             |
| [US-ACCOUNT-39](US-ACCOUNT-39-current-account.md)                 | Read the current account                         | Current when authentication is configured                                                               |
| [US-ACCOUNT-40](US-ACCOUNT-40-require-active-account.md)          | Require an active account                        | Current when authentication is configured                                                               |
| [US-ACCOUNT-41](US-ACCOUNT-41-guard-host-write-with-current.md)   | Protect a host write with the current credential | Current when authentication is configured                                                               |
| [US-ACCOUNT-42](US-ACCOUNT-42-inspect-account-access.md)          | Inspect account access before acting             | Current when authentication is configured                                                               |
| [US-ACCOUNT-43](US-ACCOUNT-43-change-account-restriction.md)      | Change an account restriction                    | Current when authentication is configured                                                               |
| [US-ACCOUNT-44](US-ACCOUNT-44-check-login-retirement-impact.md)   | Check login-method retirement impact             | Operator                                                                                                |
| [US-ACCOUNT-52](US-ACCOUNT-52-issue-reset-link-as-operator.md)    | Issue a password reset link from the shell       | Operator                                                                                                |
| [US-ACCOUNT-53](US-ACCOUNT-53-list-social-identities.md)          | Review linked social identities                  | Current when `socialAuthentication` is enabled                                                          |
| [US-ACCOUNT-54](US-ACCOUNT-54-check-custom-adapter-contract.md)   | Check a custom user adapter contract             | Current for adapter integration tests                                                                   |
| [US-ACCOUNT-55](US-ACCOUNT-55-capture-notifications-in-tests.md)  | Capture account notifications in tests           | Current for application tests                                                                           |
| [US-ACCOUNT-59](US-ACCOUNT-59-discover-authentication-methods.md) | Discover available authentication methods        | Current when `socialAuthentication` and its public managed `auth.methods` route are enabled and mounted |
| [US-ACCOUNT-60](US-ACCOUNT-60-install-account-kit-package.md)     | Install the Account Kit package                  | Operator                                                                                                |
| [US-ACCOUNT-61](US-ACCOUNT-61-obtain-session-csrf-token.md)       | Obtain a session CSRF token                      | Current                                                                                                 |
| [US-ACCOUNT-62](US-ACCOUNT-62-read-managed-profile.md)            | Read my managed profile                          | Current                                                                                                 |
| [US-ACCOUNT-63](US-ACCOUNT-63-share-transaction-helpers.md)       | Share transaction and timestamp helpers          | Current                                                                                                 |
| [US-ACCOUNT-64](US-ACCOUNT-64-use-adonisjs-session-guard.md)      | Use the Account Kit guard with AdonisJS Auth     | Current, opt-in since 0.6.0                                                                             |
| [US-ACCOUNT-65](US-ACCOUNT-65-register-provider-callbacks.md)     | Register configuration callbacks from a provider | Current with the Account Kit provider                                                                   |
| [US-ACCOUNT-66](US-ACCOUNT-66-select-account-kit-commands.md)     | Select which Account Kit commands Ace loads      | Operator                                                                                                |
| [US-ACCOUNT-67](US-ACCOUNT-67-map-account-errors.md)              | Map an account error to a public response        | Current                                                                                                 |
| [US-ACCOUNT-68](US-ACCOUNT-68-revoke-user-sign-ins.md)            | Revoke a target account's sign-ins               | Current when `sessionManagement` is enabled and `authentication` is configured                          |
| [US-ACCOUNT-69](US-ACCOUNT-69-fake-account-operation.md)          | Fake an Account Kit operation in a test          | Current for application tests                                                                           |
| [US-ACCOUNT-70](US-ACCOUNT-70-configure-password-screening.md)    | Configure screening for new passwords            | Current when screening is configured                                                                    |
| [US-ACCOUNT-71](US-ACCOUNT-71-read-extension-account.md)          | Read an account from an extension                | Current for trusted server-side extensions                                                              |
| [US-ACCOUNT-72](US-ACCOUNT-72-clear-stale-browser-session.md)     | Clear a stale browser session                    | Current with the opt-in stale browser session middleware                                                |
| [US-ACCOUNT-73](US-ACCOUNT-73-activate-guided-managed-routes.md)  | Activate guided managed routes                   | Operator                                                                                                |
| [US-ACCOUNT-74](US-ACCOUNT-74-recover-committed-follow-up.md)     | Recover a committed follow-up failure            | Operator                                                                                                |
| [US-ACCOUNT-75](US-ACCOUNT-75-cancel-pending-email-change.md)     | Cancel a pending email change                    | Current when `emailPasswordManagement` is enabled and an address change is pending                      |
| [US-ACCOUNT-76](US-ACCOUNT-76-apply-account-migrations.md)        | Apply Account Kit database migrations            | Operator                                                                                                |
| [US-ACCOUNT-77](US-ACCOUNT-77-resume-interrupted-setup.md)        | Resume an interrupted guided setup               | Operator                                                                                                |

## Stories moved to Account Admission

[Account Admission](https://github.com/Kevinjohn/oss-adonisjs-account-admission) owns the admission
journeys previously documented here. The [Account Kit 0.10.0 catalogue](https://github.com/Kevinjohn/oss-adonisjs-account-kit/tree/02762ae26ce3cc296a91f9f6a571f9a63c58f231/user-stories)
retains the original stories and identifiers.

| Historical story IDs                | Journey                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| US-ACCOUNT-24 through US-ACCOUNT-28 | Request, route gate, decision, revocation and installation                             |
| US-ACCOUNT-45 through US-ACCOUNT-51 | Listing, bootstrap, cancellation, operator evidence and decisions, and lifecycle hooks |
| US-ACCOUNT-56 through US-ACCOUNT-58 | Status, record and domain eligibility                                                  |

## Catalogue references

- [Portable template and maintenance rules](TEMPLATE.md)
- [Actors, boundaries and source map](REFERENCE.md)
- [Capability coverage](COVERAGE.md)
- [Retained boundaries and decision gaps](GAPS.md)
