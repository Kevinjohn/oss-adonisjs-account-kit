# See it run

Each recording starts with a static preview, including when reduced motion is requested or JavaScript
is disabled. When JavaScript is available, choose **Show animation** to load its animated version,
then **Hide animation** to return to the preview. The static preview and caption also appear in the
Markdown source on GitHub.

These recordings cover the selected flows listed below; they do not record every feature or
integration. Each one runs real `curl` and `node ace` commands against a new AdonisJS 7 API app with
managed JSON routes under `/api` and emails printed to the log. Long tokens are shortened and the
`content-type: application/json` header is left out on screen; the real requests send it. Social
sign-in is not recorded because it needs a live provider.

The recordings are regenerated with `pnpm demos` and `pnpm demos:setup`; see
[bin/demos](https://github.com/Kevinjohn/oss-adonisjs-account-kit/tree/main/bin/demos).

## Install check

<animated-recording data-animation="../assets/demos/doctor.svg">
  <figure class="recording">
    <img src="../assets/demos/doctor_still.svg" alt="" />
    <figcaption>
      <p>account-kit:doctor checking the configuration, limiter, APP_URL and tables in a new app</p>
    </figcaption>
  </figure>
</animated-recording>

More in [getting started](getting-started.md).

## Setup preview and apply

<animated-recording data-animation="../assets/demos/setup.svg">
  <figure class="recording">
    <img src="../assets/demos/setup_still.svg" alt="" />
    <figcaption>
      <p>account-kit:setup previewing and applying the API choices and 11-migration inventory</p>
    </figcaption>
  </figure>
</animated-recording>

This recording generates 11 migrations on a separate starter app without the managed routes.
Setup prints a JSON report;
the recording shows its pillars, file changes and next steps one line each.

More in [setup](setup.md).

## Password reset

<animated-recording data-animation="../assets/demos/password-reset.svg">
  <figure class="recording">
    <img src="../assets/demos/password-reset_still.svg" alt="" />
    <figcaption>
      <p>A reset request returns the same response for any address, the log prints the email, the link sets a new password once and fails the second time</p>
    </figcaption>
  </figure>
</animated-recording>

More in [getting started](getting-started.md).

## Signup and email verification

<animated-recording data-animation="../assets/demos/signup-verification.svg">
  <figure class="recording">
    <img src="../assets/demos/signup-verification_still.svg" alt="" />
    <figcaption>
      <p>Signup creates an unverified account and emails a verification link; after the link is used, login returns an active account</p>
    </figcaption>
  </figure>
</animated-recording>

More in [registration](registration.md).

## Invitations

<animated-recording data-animation="../assets/demos/invitations.svg">
  <figure class="recording">
    <img src="../assets/demos/invitations_still.svg" alt="" />
    <figcaption>
      <p>An invitation with a role is sent, the invitee checks the link and sets a password, and a second use of the link fails</p>
    </figcaption>
  </figure>
</animated-recording>

More in [account operations](account-operations.md).

## Email change

<animated-recording data-animation="../assets/demos/email-change.svg">
  <figure class="recording">
    <img src="../assets/demos/email-change_still.svg" alt="" />
    <figcaption>
      <p>An email change sends a confirmation link to the new address; once it is used the address changes and the old address is told</p>
    </figcaption>
  </figure>
</animated-recording>

More in [account operations](account-operations.md).

## Password change

<animated-recording data-animation="../assets/demos/password-change.svg">
  <figure class="recording">
    <img src="../assets/demos/password-change_still.svg" alt="" />
    <figcaption>
      <p>A password change on one device signs out the other: its token is rejected with 401</p>
    </figcaption>
  </figure>
</animated-recording>

More in [account operations](account-operations.md).

## Login throttling

<animated-recording data-animation="../assets/demos/login-throttling.svg">
  <figure class="recording">
    <img src="../assets/demos/login-throttling_still.svg" alt="" />
    <figcaption>
      <p>Five wrong passwords get one generic error, then the address is blocked with 429 even for the right password</p>
    </figcaption>
  </figure>
</animated-recording>

More in [authentication](authentication.md).

## Magic-link sign-in

<animated-recording data-animation="../assets/demos/magic-link.svg">
  <figure class="recording">
    <img src="../assets/demos/magic-link_still.svg" alt="" />
    <figcaption>
      <p>A magic link opened without the right verifier fails and is used up; a new link completes in the app that asked for it</p>
    </figcaption>
  </figure>
</animated-recording>

More in [magic-link sign-in](magic-link.md).

## Signed-in devices

<animated-recording data-animation="../assets/demos/devices.svg">
  <figure class="recording">
    <img src="../assets/demos/devices_still.svg" alt="" />
    <figcaption>
      <p>Listing signed-in devices, then signing out every other device</p>
    </figcaption>
  </figure>
</animated-recording>

More in [signed-in devices](signed-in-devices.md).

## Account export and deletion

<animated-recording data-animation="../assets/demos/export-deletion.svg">
  <figure class="recording">
    <img src="../assets/demos/export-deletion_still.svg" alt="" />
    <figcaption>
      <p>Exporting account data after re-entering the password, then deleting the account; login fails afterwards</p>
    </figcaption>
  </figure>
</animated-recording>

More in [account export and deletion](account-data.md).

## Operator commands

<animated-recording data-animation="../assets/demos/operator-commands.svg">
  <figure class="recording">
    <img src="../assets/demos/operator-commands_still.svg" alt="" />
    <figcaption>
      <p>account-kit:reset-link sending a reset email from the shell, and account-kit:prune deleting expired rows</p>
    </figcaption>
  </figure>
</animated-recording>

More in [operations](operations.md).
