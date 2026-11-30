# US-ACCOUNT-36 — Issue an invitation from the shell

As an application operator, I want to issue an invitation from the trusted shell so that I can invite someone without exposing a privileged HTTP capability.

**Status:** Operator
**Access:** Requires shell access and configured invitations capability; operator commands bypass actor authorisation and throttles.
**Entry:** Run `account-kit:invite <email> --role <role> [--scope <scope>] [--print]`; `invitations` must be explicitly enabled.
**Documentation:** [Operator commands](../docs/guide/operations.md), [invitation input rules](../docs/guide/account-operations.md#invitation-input-rules)
**Source:** [`commands/invite.ts`](../commands/invite.ts)
**Coverage:** [`tests/operator_commands.spec.ts`](../tests/operator_commands.spec.ts)

## Acceptance criteria

- **Inputs and result:** `operator.invite({ email, role, scope?, deliver })` returns an invitation, optional printed URL and optional follow-up fault. `role` is required and must contain 1–64 characters. The command and service preserve supplied whitespace. Sending is the default CLI mode. The service API scope is an optional string of 1–255 characters; omitted or `null` means unscoped. At the CLI, omitting `--scope` requests an unscoped invitation. `deliver` is `send` or `print`. Shell access is the authority boundary: this operation has no actor callback or public throttle; a printed URL is a bearer secret. If the address already belongs to an account, `operator.invite` throws `E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED` before it stores anything, and the command reports the failure.
- A thrown runtime error stays on Ace's `command.error`, exits nonzero and produces one safe diagnostic on stderr.

For server-side callers that need to write a related record at issuance, see the [operator invitation extension](REFERENCE.md#operator-invitation-extension).

## User flow

```mermaid
flowchart TD
 A["Operator chooses an invitation recipient, role and delivery mode"] --> B{"Is invitations enabled?"}
 B -->|No| C["Print one safe diagnostic; issue no invitation"]
 B -->|Yes| D{"Does target already have an account?"}
 D -->|Yes| E["Print one diagnostic for existing account; issue no invitation"]
 D -->|No| F["Replace pending invitation for same email and scope, invalidating its old link"]
 F --> G{"Is delivery send or explicit print?"}
 G -->|Send| H["Deliver link through configured callback"]
 G -->|Print| I["Print bearer URL to trusted terminal"]
 H --> J["Report committed result and any follow-up fault"]
 I --> J
```

## Code flow

Scope: this is the Account Kit service/command path. Host UI, route policy and external systems remain host-owned unless named.

```mermaid
flowchart TD
 A["account-kit:invite"] --> B["Call operator.invite with email, role, optional scope and deliver"]
 B --> I{"Capability and inputs accepted?"}
 I -->|No| B2
 I -->|Yes| B1{"Address already registered?"}
 B1 -->|Yes| B2["Ace retains error; completed prints one diagnostic and exits nonzero"]
 B1 -->|No| C["Transaction replaces any pending invitation for the same email and scope, invalidating its old link, and stores the new token hash"]
 C --> D{"deliver = send or print?"}
 D -->|send| E["Run configured invitation notification callback"]
 D -->|print| F["Skip delivery; include URL in result"]
 E --> H["Run operator-sourced lifecycle follow-up"]
 F --> H
 H --> G["reportOperatorOutcome prints JSON; follow-up fault also sets exit code 1"]
```

**Code references:** [implementation](../commands/invite.ts), [`issueStandaloneOperatorInvitation`](../src/operator.ts), [`reportOperatorOutcome`](../commands/operator_output.ts), [`tests/operator_commands.spec.ts`](../tests/operator_commands.spec.ts)
