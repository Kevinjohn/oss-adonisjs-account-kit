# Account notifications

## Configuration

Install and configure `@adonisjs/mail` version 10 in the application, including its real transport and a
verified sender address. Import Mail only in the application configuration; service-only imports
of Account Kit do not load it.

```ts
import {
  createActionUrls,
  createMailNotifications,
  defineConfig,
} from '@kevinjohn/adonisjs-account-kit'

const urls = createActionUrls({
  backendOrigin: 'https://api.example.com/v1/',
  appFrontendUrl: 'https://app.example.com/account/',
  destinations: {
    passwordReset: 'reset',
    emailVerification: 'confirm',
    invitation: 'invitation',
    emailChange: 'confirm-email-change',
    // magicLink: 'sign-in/link', when magicLinkLogin is enabled
  },
  environment: 'production',
})

const notify = createMailNotifications({
  from: 'Accounts <accounts@example.com>',
  brandName: 'Example',
  // emailLayout: (body) => `<div class="mail-shell">${body}</div>`,
})

export default defineConfig({
  // ...users, limiterSecret, authorization and other application policy...
  users,
  limiterSecret,
  urls,
  notify,
  delivery: 'best-effort',
})
```

The code sample's `users` and `limiterSecret` are application values, not package exports.
`createMailNotifications` uses the AdonisJS Mail service, resolved when each message is sent.
Config files load before AdonisJS services exist, so do not pass the imported `mail` service
object; to use a different mailer, pass `mail: () => myMailer`. A
custom callback object remains supported in place of `createMailNotifications`; individual
callbacks can be overridden by spreading the maintained set first. The mail integration owns
message content and transport calls, while the application owns the sender identity and Mail
transport. `emailLayout` wraps escaped package content; treat that callback as trusted
application code. `brandName`, `from`, and `emailLayout` do not affect token issuance.

For local development, [replace the generated throwing callbacks with the log recipe](../recipes/development-mail.md).
That renders a live proof into the application's private log and does not send email or establish
recipient delivery. Production requires the application's configured real Mail transport and a
verified sender.
The exported `*Provision` classes hold action-link values for the maintained callbacks; they
are not AdonisJS `BaseMail` subclasses. Pass callbacks returned by `createMailNotifications`
to Account Kit rather than passing those values directly to `mail.sendLater`.

An email contains a browser link. The application supplies that browser landing page and its
password-entry or confirmation form. The page calls the relevant backend operation; the mail
link itself does not complete a reset or confirmation. An API-only development install may copy
proofs from an explicitly configured local capture transport and call the backend operation
manually. The API example's captured callbacks, dispatcher, and outbox are deterministic
test/demo fixtures, not a production transport or worker: receiver idempotency is kept in memory,
the dispatcher stops at the first failed row, and it has no backoff or safe concurrent claims.
The [API copy maps](../../examples/api/README.md#copy-maps) mark these files at the copy decision.
Production readiness requires a real transport and destinations for all enabled action flows.

`backendOrigin` is the public backend URL; `appFrontendUrl` is the public browser URL. Both may
contain a base path, which is preserved. Destinations are relative paths below
`appFrontendUrl`. The configuration refuses to load when an enabled capability needs a destination
that `createActionUrls` lacks. Request `Host` and forwarded headers never supply these values.
Public production origins must be HTTPS; HTTP is accepted only for loopback development. Configure
trusted proxies by their known addresses and verify secure cookies under TLS termination in the
consuming application. Forwarded headers alone do not prove a request is secure.
The generated URLs contain bearer proofs. By default `createActionUrls` places the token in the
URL fragment (`<destination>#token=<token>`) so browsers do not send it in the HTTP request target
to reverse proxies, CDNs or server access logs (OWASP ASVS V14.2.1). Read the fragment client-side,
strip it from `window.location`, and post `{ token }` in the JSON request body. Server-rendered
pages that cannot read fragments may opt into `tokenPlacement: 'path'`, in which case you must
redact proof paths at every proxy, access logger, analytics and error-reporting boundary. Set proof
landing pages and responses to `Cache-Control: no-store` and a strict
`Referrer-Policy: no-referrer`, and avoid third-party resources on those pages. Carry the proof
only to the intended backend operation. These controls apply to both configured frontend paths
and any manual development path.

Call `notificationReadiness` with the selected environment, delivery mode, origins, enabled
capabilities, destination paths, and the application's selected `transport` behaviour (`delivery`,
`capture`, or `discard`). It reports missing destinations, insecure origins, and
capture in production. `delivery: 'durable'` is an application declaration: verify its worker,
retry and terminal-failure handling for both action links and security notices, then pass
`durableChecks: { worker: true, retries: true, terminalFailures: true, actionLinks: true,
securityNotices: true }` when producing the readiness report. Without such a
system, choose `best-effort`; this is allowed in production and the report says so.

## How it works

The maintained templates cover password-reset, activation, invitation, email-change and magic-link
links, plus password-reset, password-change, email-change, social-link and social-unlink security
notices and an account-deletion confirmation. Each message has an HTML heading, descriptive link text
when it has an action, and a plain-text version containing the full URL when applicable. The
[custom email callback reference](../recipes/email-templates.md) lists every callback, recipient and
operation timing.
Dynamic text and URLs are HTML escaped. `createMailNotifications` calls AdonisJS Mail's
`sendLater`, after the account operation has committed. It does not install a queue or outbox.
Social notices name Google or GitHub and go only to the account address confirmed at the time
of the relationship change. Pending provider associations and unconfirmed addresses do not
trigger them. Configure the maintained callbacks directly through `notify` when enabling
`socialAuthentication`; no separate social transport is needed.

`sendLater` acceptance means the configured Mail delivery mechanism accepted the message; it
does not prove recipient delivery. With `best-effort`, Account Kit does not retry a failed or
lost message. Record failures privately with an operation ID and message kind, omitting proofs,
full URLs, passwords, and unnecessary personal data. A delivery-only failure is reported as
`E_ACCOUNT_KIT_DELIVERY`. An observer or commit-listener failure is reported as
`E_ACCOUNT_KIT_POST_COMMIT` and includes the cause of any delivery that also failed. Both carry
`committed: true`, so never
blindly repeat a non-repeatable mutation. A transport failure _after_ `sendLater` accepts the
message is observable through the application's Mail transport or worker logs, not a later
Account Kit exception. Password-reset request HTTP handlers return the same generic `202`
acknowledgement for known and unknown addresses, even when delivery fails after commit. This privacy
response is not evidence that the notification callback ran or the message reached a recipient. If
a local request is acknowledged without a log entry, check that the generated callback was
replaced, the configured `urls.passwordReset` destination is correct, and the application logger
is visible, and the address belongs to an account in the selected local database. Unknown addresses
receive the same acknowledgement without a message. In production, check the configured transport and its worker or provider status;
`sendLater` acceptance alone does not prove delivery.
With Mail's default in-memory messenger, a later transport failure emits the
`queued:mail:error` event. Subscribe in the application and record a private, redacted failure
with an operation correlation ID where available; queue acceptance alone cannot prove recipient
delivery. The Mail event itself does not carry the Account Kit operation ID.
Mail's normal `mail:queueing` and `mail:queued` events also include rendered message bodies
and bearer-proof URLs. Never log entire Mail lifecycle event payloads; allowlist only safe
diagnostic fields such as message kind, transport outcome, and an application correlation ID.

### Detaching delivery with an existing queue

`passwordReset.request` and `magicLink.request` await `notify` and `onLifecycleNotification`
before returning, relying on `minRequestMs` (default `300ms`) to equalize response timing. If your
application already runs a background queue and uses a slow external SMTP or HTTP mail provider,
enqueueing asynchronously keeps known-address requests inside `minRequestMs` without changing
Account Kit.

**With `createMailNotifications`:** register a custom AdonisJS Mail messenger so `mail.sendLater`
only pushes a job onto your queue:

```ts
import mail from '@adonisjs/mail/services/main'

mail.setMessenger((mailer) => ({
  async queue(compiledMail, sendConfig) {
    await queue.add('account-mail', {
      mailerName: mailer.name,
      compiledMail,
      sendConfig,
    })
  },
}))
```

In the worker, deliver the compiled message with `mail.use(job.mailerName).sendCompiled(job.compiledMail, job.sendConfig)`.

**With custom `notify` callbacks:** enqueue the job directly and return as soon as it is accepted:

```ts
notify: {
  ...otherCallbacks,
  passwordResetProvision: async (user, url) => {
    await queue.add('account-reset-mail', { to: user.email, url })
  },
}
```

Queued payloads for proof flows contain bearer URLs. Protect queue storage at rest, avoid logging
raw job payloads or dead-letter bodies, and stop retrying jobs once the token's `expiresIn` window
has passed.

### Durable delivery

For durable delivery, the application must persist a notification intent in the same transaction
as the account change and send it from an application-owned worker after commit. Here is the
shape of an application-owned credential notice intent:

```ts
onCredentialsChangedTransaction: async (user, context, trx) => {
  if (context.operation !== 'password_reset' && context.operation !== 'password_change') return
  await trx.table('application_notification_outbox').insert({
    operation_id: context.operationId,
    kind: context.operation,
    user_id: user.id,
    recipient_email: user.email,
    state: 'pending',
  })
},
```

Use a unique key on `(operation_id, kind)` and have the worker send to the captured event-time
`recipient_email`; do not re-resolve it from a later account state. Protect this personal data
at rest and remove it under the application's retention policy. Claim records safely across
workers, retry transient failures with
backoff, and retain terminal failures for alerting and manual repair. Keep the record until
delivery is acknowledged or the application's retention policy expires. External delivery can
occur twice if a worker crashes after sending but before acknowledging, so use receiver-side
deduplication where possible; do not claim exactly-once delivery. Link intents need their proof
and expiry captured in the same transaction, with encrypted or otherwise protected storage for
bearer tokens. The package's existing transaction hooks do not cover every link issuance, so
an application requiring durable links must integrate the relevant operation transaction
boundary; `delivery: 'durable'` alone cannot make links durable. A link expires according to
`expiresIn` even if queued; workers should stop retrying expired links. Security notices have
no action token and should retain enough non-secret context for later diagnosis. For a notice
to the previous address after an email change, capture that address transactionally before it
is replaced.

Development capture must be explicit in the application's Mail transport and should identify
captured messages as local artefacts. Do not use a silent discard transport in production or
present a captured message as delivered to its recipient.

## Files and migrations

In the consuming application, install and configure AdonisJS Mail in `config/mail.ts`, register
its provider and command in `adonisrc.ts`, and add sender, public-origin and transport references
to `start/env.ts` and the environment file. Set `notify`, `urls` and `delivery` in
`config/account_kit.ts`; existing custom callback implementations may stay. The application
must supply browser landing pages for enabled proof flows. A durable choice additionally needs
an application migration for its outbox or queue state, a worker, retry and failure monitoring,
and operational configuration. Account Kit does not generate those application files.

## Before deployment

Configure the application Mail transport, sender, public origins and browser destinations. Send
a development test message and inspect both HTML and text. Follow each link to the application
page and exercise its backend operation. Test a transport failure and check that the committed
account state is intact, the error is recorded privately, and the public password-reset
acknowledgement remains generic. For production, verify the actual delivery mode and any
application-owned worker operations before marking readiness complete.

Before accepting an application that uses `@adonisjs/mail@10`, review the current [dependency audit assessment](../reference/compatibility.md#dependency-audit-assessment) and audit the installed application tree. Mail `10.4.0` declares Nodemailer `^9.0.3`, which resolved to `9.1.1` in the assessed root lockfile and is affected by the advisories listed there. This package accepting Mail 10 as an integration version describes API compatibility, not security clearance. Mail issue [#188](https://github.com/adonisjs/mail/issues/188) and [PR #187](https://github.com/adonisjs/mail/pull/187) remain open as of 2026-11-05. Do not force Nodemailer 10 under Mail 10.4.0: its Postmark transport imports `mimeFuncs` from `nodemailer/lib/mime-funcs/index.js`, an import incompatible with Nodemailer 10 as shown in [PR #187](https://github.com/adonisjs/mail/pull/187/files). Reassess when Mail publishes a compatible supported release.
