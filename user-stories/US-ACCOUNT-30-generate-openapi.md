# US-ACCOUNT-30 — Generate an OpenAPI document for mounted routes

As an application operator, I want to write a contract for the managed endpoints actually registered so that I can provide clients and reviewers with the active route surface.

**Status:** Operator
**Access:** Managed routes must already be registered in the application route inventory.
**Entry:** Run `account-kit:openapi [--output <path>] [--title <title>] [--api-version <version>]` or import `generateManagedOpenApi` from the package’s `/http` subpath.
**Documentation:** [OpenAPI reference](../docs/reference/openapi.md)
**Source:** [`commands/openapi.ts`](../commands/openapi.ts)
**Coverage:** [`tests/openapi_command.spec.ts`](../tests/openapi_command.spec.ts)

## Acceptance criteria

- **Inputs and result:** `account-kit:openapi` accepts optional `--output`, `--title` and `--api-version`; title and version default to the host package name and version, with `Account API` and `0.0.0` as fallbacks. Without output it prints JSON to stdout. An output path is resolved from the application root. It commits/inspects the host router and refuses when no managed route registration exists.

- Programmatic callers supply `registration` from the managed route mount and `info: { title, version }`. Pass the resolved Kit configuration as `config` so the schema uses the mounted verification mode. The helper returns the OpenAPI document object and leaves output to the host.
- For a mounted endpoint that sets a new password, its generated contract describes policy refusals and includes a 503 response for required password screening outages. See [screening configuration](US-ACCOUNT-70-configure-password-screening.md). When `emailVerification.completionMode` is `'confirm-only'`, `account-kit:openapi` passes it through so `auth.emailVerification.complete` requires a JSON body containing only `token`. Its response documentation omits the password policy note and the screening outage response.
- A mount that replaces the signup validator for [email-first signup](US-ACCOUNT-02-create-and-verify-account.md) must supply `openapi.requestBodies['auth.signup']` matching that validator. Generation names the missing schema if the host omitted it.
- Mounts that customise the account representation need an `openapi.accountSchema` for operations that return it, including social flow results and token handoff.
- A mount with the [private signup response option](US-ACCOUNT-02-create-and-verify-account.md) generates signup success as 202 `{ message }` with `Cache-Control: no-store`. The usual 201 account or credential response and the 202 committed-failure body are absent for this signup mode.

## User flow

```mermaid
flowchart TD
 A["Operator runs OpenAPI command"] --> B{"Are managed routes registered?"}
 B -->|No| C["Print actionable error and exit nonzero"]
 B -->|Yes| D{"Can the command generate the contract for the mounted endpoints?"}
 D -->|No: configuration or schema error| C
 D -->|Yes| E{"Was an output path supplied?"}
 P0["Host supplies mounted route inventory and document metadata"] --> P1["Generate OpenAPI document or report missing schema"]
 E -->|No| F["Print document to stdout"]
 E -->|Yes| G{"Can the command write the selected file?"}
 G -->|Yes| H["Report the written file"]
 G -->|No| I["Report the write failure"]
```

## Code flow

Scope: this is the Account Kit service/command path. Host UI, route policy and external systems remain host-owned unless named.

```mermaid
flowchart TD
 A["account-kit:openapi"] --> B["Commit queued router and inspect ManagedRoutes.registration"]
 B --> C{"Registration exists?"}
 C -->|No| D["Throw OpenAPI command error; Ace completion logs it and exits nonzero"]
 C -->|Yes| S["Resolve session cookie and host package defaults"]
 S -->|Session configuration fails| K0["Propagate configuration error"]
 S -->|Resolved| CM["Pass resolved Kit configuration to generateManagedOpenApi"]
 CM --> E{"generateManagedOpenApi iterates mounted endpoints. Which contract applies?"}
 P0["Host calls generateManagedOpenApi with registration, info and resolved config or legacy verification mode"] --> E
 E -->|Private auth.signup| O["Document signup success only as 202 with a message and no-store header"]
 E -->|Confirm-only verification completion| CO["Require a JSON token body and omit password screening responses"]
 CO --> N
 E -->|Other mounted routes| P["Build their standard strategy-specific response schemas"]
 O --> N["Build error responses and add the endpoint to the document"]
 P --> N
 N -->|More endpoints| E
 N -->|Finish generation| V{"Generation succeeds?"}
 V -->|Command failure| D
 V -->|Programmatic failure| ER["Throw to host"]
 V -->|Programmatic success| DOC["Return OpenApiDocument to host"]
 V -->|Command success| F{"--output supplied?"}
 F -->|No| G["Print JSON"]
 F -->|Yes| H["Resolve path and write JSON"]
 H --> I{"Write succeeds?"}
 I -->|Yes| J["Report written path"]
 I -->|No| K["Throw OpenAPI command error; Ace completion logs it and exits nonzero"]
```

**Code references:** [public HTTP export](../src/http/main.ts), [generator options](../src/http/openapi_types.ts), [command](../commands/openapi.ts), [response generation](../src/http/openapi.ts), [endpoint schemas](../src/http/openapi_schemas.ts), [`tests/openapi_command.spec.ts`](../tests/openapi_command.spec.ts)
