# Registration

## Configuration

The generated configuration enables `registration` and sets `registration.availability: 'open'`.
Every configuration must include availability explicitly, even when registration is disabled.
When `enabled` is omitted, both registration and invitations are disabled; applications must
select either capability explicitly.
Choose `open`, `closed`, or `application`. `open` is the recommended public default. `closed` rejects creation with `E_ACCOUNT_KIT_AUTHORIZATION` (403);
`application` lets the application own the signup decision. Pass a trusted admission callback
as the second argument to `kit.registration.register`, or supply `extensions.registration.admit`
for managed signup. A call in application mode without an admission callback throws
`E_ACCOUNT_KIT_REGISTRATION_ADMISSION_REQUIRED`. The setup
command excludes managed signup in application mode. Enable `emailVerification` and configure
`urls.emailVerification` and `notify.accountActivationProvision` to deliver activation proofs.

Enabling `registration` without `emailVerification` is supported when the application owns
activation. `registration.register` still creates an inactive account, stores an activation proof,
and calls `notify.accountActivationProvision`, but the `emailVerification` service group remains
disabled. Account Kit cannot inspect, resend or complete that proof in this configuration. The host
must provide a separate activation path before granting active access. Enable `emailVerification`
when users should complete the activation link through Account Kit.

Keep request validation and field-error responses in the application's HTTP layer. For example, the
API example validates `email` and `password` plus an optional `fullName` with its signup validator before calling
`registration.register`. Return those validation failures through the app's normal validation path;
do not use a users-adapter mapping error as a form-validation response. Translate a duplicate-email
service error to the application's `email` field error separately.

`registration.mapFields(input)` is the service-level boundary for extra profile data: it selects and
validates the allowed application fields and returns a plain object. When configured, it runs even
if `registrationData` is omitted, so it can require profile fields. The API example maps a missing
or blank `fullName` to `null`. Without a mapping, only omitted
`registrationData` is accepted. The returned keys cannot control IDs, email, passwords, verification
state, or roles. For the same `fullName` example, the controller passes `{ fullName }` as
`registrationData`, and `mapFields` returns `{ fullName: trimmedName }` or `{ fullName: null }`.

The users adapter receives that trusted result and maps it to the model properties or physical
columns used by the application. This persistence mapping does not repeat request validation or
choose the form's error response. See [users adapters](adapters.md#registration-data) for examples.

`passwordPolicy` governs newly established passwords. Its defaults are `minLength: 8`,
`maxLength: null`, `letters: false`, `mixedCase: false`, `numbers: false`, `symbols: false`, and
`minScore: 0` of 4. Lengths count Unicode code points, with a service ceiling of 256. A configured minimum or
maximum over 256, or a minimum over the maximum, is rejected. Login still verifies an existing
password even when a newer policy would reject it. The strength score estimates entropy from
length and character variety; a long passphrase can score higher without mixed case or symbols.

## Keep account existence private on managed signup

**Available from v0.14.0.** The
[v0.13.0 guide](https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/v0.13.0/docs/guide/registration.md)
covers the tagged release's default signup.

Set `extensions.registration.hideAccountExistence: true` in the
`ManagedRoutes.register(router, options)` call for public signup. Keep any existing admission
callback or replacement validator on the same `registration` object.

Eligible new and duplicate requests return HTTP 202 with a generic `message` and
`Cache-Control: no-store`. The handler leaves sign-in to the user and attempts activation
delivery after a new account commits.
After signup, send users to an inbox prompt and let them sign in separately. The application
can translate `account_kit.registration.accepted` through its request i18n instance.

Validation, throttling and admission still apply. Admission and validation callbacks must use
the same policy response for eligible addresses, regardless of account existence. The option
covers HTTP status, body and headers. Activation delivery still runs after commit and can affect
response time. Trusted callers of `kit.registration.register` still receive the distinct
duplicate-email exception.

## Screen new passwords

The same screening options apply to registration, invitation acceptance, password change, password
reset and activation. New `account-kit:setup` choices enable `rejectCommon` and
`rejectAccountEmail`. When configuring Account Kit directly with `defineConfig`, both default to
`false`. Setup choices saved before these defaults omit both flags and keep that behaviour until you enable them. You can enable the offline checks independently of the optional breach service.

```ts
passwordPolicy: {
  minLength: 15,
  rejectCommon: true,
  rejectAccountEmail: true,
  contextWords: ['Harbourstone'],
  breached: { failureMode: 'closed', timeoutMs: 1000 },
},
```

- `rejectCommon` checks the whole password against 13,000 normalised entries from the bundled SecLists data,
  including at least 3,000 entries of 15–128 Unicode code points. The package ships digests and needs no network access for this check.
- `rejectAccountEmail` rejects passwords containing the full email address or its local part.
  Registration uses the submitted, validated address. Invitation acceptance uses the invitation
  address, and change, reset and activation use the account address associated with the proof.
- Use policy-level `contextWords` for shared terms, such as the app name. Application-owned handlers
  can also pass `contextWords: ['Example Company', trustedDisplayName]` in any of the five operation
  inputs. Take those terms from trusted application data. Managed endpoints use policy-level terms
  and the same account email check.
- Offline comparisons use Unicode NFKC normalisation and lowercase. Context terms are trimmed,
  must have at least four Unicode code points and match anywhere in the password. These comparisons
  leave the password itself unchanged.
- `breached` enables the [Pwned Passwords range API](https://haveibeenpwned.com/API/v3#PwnedPasswords).
  Account Kit sends just the first five hex characters of the new password's SHA-1 hash over HTTPS,
  asks for response padding, and checks the remaining characters locally. Short-lived requests
  run before the write transaction. The deadline includes reading the response body. It defaults
  to 1,000 milliseconds and accepts 1 to 3,000 milliseconds.
- Choose `failureMode: 'open'` to proceed when the service fails or times out, or `'closed'` to
  stop the operation and return a retryable error. Both modes reject a positive match. Omit
  `breached` to keep screening offline. The common list, email check and any configured terms
  continue to apply in either mode.

The [error reference](../reference/errors.md#catalog) lists the
field errors for each rejection and the retry response for a required breach check. A rejected
password leaves an invitation, activation or reset proof available for another attempt.

## How it works

<AnimatedRecording
  recording="signup-verification"
  description="Signup creates an unverified account and emails a verification link; after the link is used, login returns an active account"
/>

`registration.register({ email, password, registrationData? })` normalises the address and creates
an inactive account with `email` and `unverifiedEmail` equal. The account and a hashed one-use
activation proof commit in one transaction. A unique email constraint decides concurrent attempts;
all duplicate account states produce `E_ACCOUNT_KIT_REGISTRATION_EMAIL_ALREADY_REGISTERED` (422). An HTTP
controller should translate it to the same `email` field error using the `unique` rule, regardless
of whether the account is verified, inactive, passwordless, or restricted.

For application-owned admission, run the policy against the normalised email in the supplied
transaction. Resolve to admit the request or throw to refuse it. Use the same transaction for
related writes.

```ts
await kit.registration.register({ email, password, registrationData }, ({ email }, trx) =>
  admission.requireApproval(email, trx)
)
```

After commit, the configured callback delivers the proof. Delivery or observer failure reports a
committed failure; the account and proof remain. Do not retry registration as if it rolled back.
The account can request a new activation proof through `emailVerification.send`, or use password
reset. A failed delivery clears the one-minute resend cooldown so the next request can replace
the proof and attempt delivery immediately. After successful delivery, a resend inside the window
returns `'sent'` without calling the notification callback again. If the window cannot be reopened,
Account Kit still reports the original delivery failure. Enable
`NODE_DEBUG=account-kit:verification-resend` to see the resend reset diagnostic. Applications can establish a limited credential through `authentication.login` immediately
after successful registration. `authentication.requireActive` denies protected access with 403
`E_ACCOUNT_KIT_UNVERIFIED_EMAIL` in both bearer and session integrations. Verification resend and logout remain
available to inactive accounts.

An activation proof requires a fresh password. This also applies when an existing active account
has neither a pending address nor a verification timestamp. The account can confirm its stored
address through activation or password reset.
With `emailVerification.complete({ token, password })`, the claimant's password replaces the earlier
password under the account lock. The same transaction invalidates prior bearer credentials or
advances the browser-session revision. In-flight login cannot issue a usable credential from the
old password after that claim. Active-account email changes retain their separate proof behaviour.

## Files and migrations

The service and policy live in `src/registration.ts` and `src/password.ts`, with configuration and
types in `src/config.ts` and `src/types.ts`. Inactive activation is in `src/verification.ts`. The
API example provides the application-owned signup route, selected-guard credential integration,
and the password-bearing verification completion route. This capability adds no schema migration;
it uses the users and verification-proof schema described in
[identity creation](identity-creation.md).

## Before deployment

Set registration availability explicitly, review the trusted field mapping and user adapter, and
confirm the users table has a unique normalised email key. Wire the application-owned signup
controller to validate request fields and translate duplicate errors consistently. Give inactive
credentials access only to verification resend, logout, and other intentionally limited actions.
Completion is a POST with a fresh password and confirmation; a token alone does not claim an
inactive account. Exercise both
guard modes and both databases before deployment.
