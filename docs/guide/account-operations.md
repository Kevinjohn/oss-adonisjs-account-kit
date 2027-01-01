# Account operations

## Configuration

Enable the required capabilities from `passwordReset`, `emailVerification`,
`emailPasswordManagement`, and `invitations`. Configure the corresponding URL and notification
callbacks, the shared `passwordPolicy`, and credential revocation through
`onCredentialsChangedTransaction` when revocation must commit with an account change. Proof
lifetimes default to one hour for reset, activation, and email change, and seven days for
invitations. `emailPasswordManagement` requires `emailVerification` plus its activation URL
and notification callback, because inactive address changes complete through activation.
`tokenSecretLength` defaults to 40 bytes. The application owns mail delivery and
permission callbacks; invitations deny by default when permission is not configured.
Profile fields require `registration.mapFields` and the adapter's `updateRegistrationData`
method. The maintained Lucid adapter uses its configured `mapRegistrationData` callback for
both creation and updates.

## How it works

<animated-recording data-animation="../assets/demos/invitations.svg">
  <figure class="recording">
    <img src="../assets/demos/invitations_still.svg" alt="" />
    <figcaption>
      <p>An invitation with a role is sent, the invitee checks the link and sets a password, and a second use of the link fails</p>
    </figcaption>
  </figure>
</animated-recording>

<animated-recording data-animation="../assets/demos/email-change.svg">
  <figure class="recording">
    <img src="../assets/demos/email-change_still.svg" alt="" />
    <figcaption>
      <p>An email change sends a confirmation link to the new address; once it is used the address changes and the old address is told</p>
    </figcaption>
  </figure>
</animated-recording>

<animated-recording data-animation="../assets/demos/password-change.svg">
  <figure class="recording">
    <img src="../assets/demos/password-change_still.svg" alt="" />
    <figcaption>
      <p>A password change on one device signs out the other: its token is rejected with 401</p>
    </figcaption>
  </figure>
</animated-recording>

### A link inspection does not consume proof

`passwordReset.inspect`, `emailVerification.inspect`, and
`emailPasswordManagement.inspectEmailChange` return a boolean for an unexpired proof bound to
the account's current email state. They do not alter it. Completion is an explicit operation:
reset, activation, and email change consume a matching proof once in the same transaction as
their account update. Activation and reset establish a password under the shared policy and
reconcile the account's credentials through the configured hook.

### A resend inside one minute preserves the link

Activation resend and a repeated request for the same pending address return the same successful
acknowledgement inside one minute. They do not issue another message or replace the link. A
`'sent'` result from `emailVerification.send` means a current activation link is available; it
does not prove this invocation delivered a message. When the notification callback throws, the
cooldown is lifted, so an immediate retry issues and sends a new link. A
later resend, or one after the link has expired, replaces the proof. An active account's pending email change leaves its confirmed
address usable until completion. Requesting that confirmed address cancels a pending change;
requesting another pending address supersedes it. An inactive account's new address changes both
address columns and receives an activation link. It stays inactive until the recipient submits
that link with a new password.

### Profile updates write only configured account fields

`emailPasswordManagement.updateProfile({ actorId, currentPassword, email?, registrationData?, keepCurrent? })`
requires identity proof even when only `registrationData` changes. Supply `currentPassword`, or
a purpose-bound `recentProof` for a social-only account. The email follows the same pending-address branches
as `requestEmailChange`, while `registrationData` passes through the configured field mapper
before the adapter. Both writes occur under one account lock and transaction; a failure in
either rolls back both. The returned account is reloaded after those writes. Transform it to
an explicit HTTP representation instead of serialising adapter or model internals.

### Invitation authority is fixed at issuance

Send, resend, list, and revoke require configured application permission. Acceptance is
password-based and consumes the invitation once. Different scoped links for the same address
serialise on the unique user email before consuming invitations; after one acceptance consumes them, another
acceptance receives the normal used-link refusal. It does not recheck the inviter's later
permission or disabled state. The `role` and `scope` are opaque application data; use
`onInvitationAccepted(user, invitation, trx)` for required membership or role writes in the
acceptance transaction. Closed ordinary registration does not disable invitation acceptance.
`kit.invitations.list` returns a page with `items` and `nextCursor`. Pass a returned cursor as
`cursor` for the next page. A null `nextCursor` marks the final page. Account Kit passes the
requested scope to `authorize.listInvitations`, which must return exactly `true` to allow access.
MySQL's default collation compares scopes
without regard to case or accents, so on MySQL use scopes that differ in more than case. The
[workspace invitation recipe](../recipes/multi-tenant.md) keeps creation, listing and management
permissions bound to the selected workspace.

### Invitation input rules

Role and scope lengths use JavaScript string length.

- Send requires an email address and a role. Account Kit normalises email for lookup and
  storage. Roles must contain 1–64 characters. Managed HTTP trims the role before validating
  its length, so a whitespace-only role fails. Direct `invitations.send`, `operator.invite`
  and the operator commands validate the role as supplied and preserve its whitespace.
- Scope is exact application text of 1–255 characters, including any whitespace. On send,
  an omitted or `null` scope creates an unscoped invitation. Omit `--scope` for an unscoped
  operator invitation.
- Listing accepts an integer page size (`limit`) from 1 to 100 and defaults to 25. Omitting
  scope lists across scopes subject to host authorisation. Direct `invitations.list` also
  accepts `scope: null` to select only unscoped invitations. The managed list query accepts a
  scope string or omission.

### Delivering an invitation link yourself

`invitations.send` and `invitations.resend` email the link and return the `Invitation`, which never
contains it. When the application hands over the link itself, for example because mail is not
configured, pass `{ deliver: 'manual' }` as the second argument:

```ts
const { invitation, url } = await kit.invitations.send(
  { actorId, email, role },
  { deliver: 'manual' }
)
```

Nothing is emailed: `notify.invitationProvision` does not run, although the capability still
requires it. The permission checks, throttles and lifecycle events are those of a default call.

Whoever holds the link can create the account for the invited address with a password of their
choosing. The address then counts as verified, and every pending invitation for it is accepted, in
all scopes. Offer the link only to inviters you trust with that; `authorize.invite` alone does not
say so. Show it once, and keep it out of logs and stored responses.

The option is not part of the input because applications spread request bodies into the input, and a
client must not be able to ask for the link. Any other second argument throws
`E_ACCOUNT_KIT_INVALID_INPUT`. The managed HTTP endpoints always email the link.

If a follow-up fails after the commit, the call throws `E_ACCOUNT_KIT_POST_COMMIT` without the URL;
find the invitation with `invitations.list` and resend it with the same option to get a new link.

### Signing in with the invited address

An invited person may never open the link: the email is late, or they click "Sign in with Google"
first. When core first confirms control of an address that holds an unused, unexpired invitation,
it accepts that invitation the way the link would. That happens in three places:

- a new social account whose provider reports the address as verified;
- account activation (`emailVerification.complete`, or a social confirmation), which also covers a
  password registration and an unverified provider address;
- a password reset (`passwordReset.reset`) that confirms an account whose address was never
  confirmed.

In the same transaction, every pending invitation for the address is deleted and
`onInvitationAccepted(user, invitation, trx)` runs once per invitation, in ascending `scope` order.
After commit, `invitation.accepted` is reported for each, with the same fields as for the link. If a
callback throws, the new account, the activation or the reset is rolled back and the invitations
stay. A missing or expired invitation changes nothing. The emailed link then answers `E_ACCOUNT_KIT_INVALID_TOKEN`,
because the invitation was already accepted by signing in.

An existing account never accepts an invitation, and changing the account's email to an invited
address does not accept it either. The `invitations` capability must be enabled. Social sign-up must
also be allowed by `registration.availability`, and `admit` still runs first.

## Files and migrations

`src/password_reset.ts`, `src/verification.ts`, and `src/credentials.ts` implement proof
inspection, issuance, and completion. `src/invitations.ts` retains issuance-time invitation
authority. No application file is generated by these service changes. Managed route wiring is
an application integration step.

## Before deployment

Route email-link GET requests to read-only inspection or an application confirmation page. Use
POST for completion, and set `Cache-Control: no-store` and `Referrer-Policy: no-referrer` on
proof responses. Redact the token path segment from access logs. Present the same public
acknowledgement for known and unknown password-reset addresses, including delivery or
post-commit failures; inspect operational failures privately. Protect application-owned routes
with the selected credential revocation and active-account policies. Configure invitation
permissions explicitly and keep the accepted role's business meaning in application code.
