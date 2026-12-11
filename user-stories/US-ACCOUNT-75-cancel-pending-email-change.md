# US-ACCOUNT-75 — Cancel a pending email change

As a signed-in account holder, I want to cancel the pending change to my sign-in email so that my current address remains in use and the pending confirmation link cannot complete it.

**Status:** Current when `emailPasswordManagement` is enabled and an address change is pending
**Access:** The browser examples require an authenticated request and the account's current password. Direct service integrations also support an eligible recent `email_change` proof.
**Entry:** In the Hypermedia and Inertia examples, open **Email settings** and choose **Cancel pending change**. The host can instead submit the current address to the profile update service or managed PATCH `account/profile`.
**Documentation:** [Account operations](../docs/guide/account-operations.md)
**Source:** [Profile update](../src/profile_update.ts), [Hypermedia controller](../examples/hypermedia/app/controllers/email_changes_controller.ts), [React controller](../examples/inertia-react/app/controllers/email_changes_controller.ts), [Vue controller](../examples/inertia-vue/app/controllers/email_changes_controller.ts)
**Coverage:** [Email change service tests](../tests/credentials_email_change.spec.ts), [Hypermedia journey](../examples/hypermedia/tests/browser/account_journey.spec.ts), [React journey](../examples/inertia-react/tests/functional/settings_journey.spec.ts), [Vue journey](../examples/inertia-vue/tests/functional/settings_journey.spec.ts)

## Acceptance criteria

| Field            | Control                                      | Required/default/conditions                                                                                                                                           |
| ---------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current password | Password input named `cancelCurrentPassword` | Required by server validation, initially blank, with current-password autocomplete. The examples render the form only while a different pending address is displayed. |

- Select **Cancel pending change**. Inertia disables the button and shows **One moment…** while submitting. Hypermedia turns an incorrect password or unconfirmed-identity error into a flashed password error and redirects back. React and Vue send the submission through their normal error handling.
- On success, the browser examples show a confirmation after redirecting to email settings. The current address remains in place; the pending address and its verification proof are removed. A later attempted completion of the old link is refused.
- HTTP clients use `email` set to the current address and supply the identity proof used for changing email. They receive the managed profile update response. Requesting the same address for an account whose current address needs activation is the separate branch in [US-ACCOUNT-06](US-ACCOUNT-06-change-email.md).

## User flow

```mermaid
flowchart TD
  A["Open Email settings"] --> B{"Is a different address pending?"}
  B -->|No| C["No cancellation control is shown"]
  B -->|Yes| D["Enter Current password and select Cancel pending change"]
  D -->|Refused| E["See the error and correct the current password"]
  D -->|Accepted| F["Return to Email settings with the original address"]
  F --> G["The previous confirmation link can no longer complete the change"]
```

## Code flow

```mermaid
flowchart TD
  A["Example EmailChangesController.cancel validates cancelCurrentPassword and reads signed-in user"] --> C["updateProfile validates and throttles, then confirmActor checks identity proof in the transaction"]
  B["Managed account.profile.update resolves current account and validates the input with the profile validator or host extension"] --> C
  A -->|Invalid form| X["Return example validation error"]
  C -->|Refused| X2["Propagate error; Hypermedia flashes password error for its recognised refusals"]
  C -->|Accepted| D{"Supplied email matches current email with a different pending change?"}
  D -->|No| H["Continue with the matching email state in US-ACCOUNT-06"]
  D -->|Yes| E["Clear unverified email and email verification token, reload account and commit"]
  E -->|Browser example| F["Flash confirmation and redirect to Email settings"]
  E -->|Managed profile| G["Return represented account"]
```

**Code references:** [Example email settings view](../examples/hypermedia/resources/views/pages/settings/email.edge), [React form](../examples/inertia-react/inertia/pages/settings/email.tsx), [Vue form](../examples/inertia-vue/inertia/pages/settings/email.vue), [example route](../examples/hypermedia/start/routes.ts), [example validator](../examples/hypermedia/app/validators/email_change.ts), [profile update and actor confirmation](../src/profile_update.ts), [managed profile handler](../src/http/handlers_email_password_management.ts), [other email states](US-ACCOUNT-06-change-email.md#code-flow)
