# US-ACCOUNT-67 — Map an account error to a public response

As an application developer, I want to map Account Kit exceptions to safe HTTP responses so that my own routes can report errors consistently with managed routes.

**Status:** Current
**Access:** Host application code handles the exception and decides how to send the returned response.
**Entry:** Call `accountErrorResponse(error, options?)` from the root package export.
**Documentation:** [Error responses](../docs/reference/errors.md)
**Source:** [`accountErrorResponse`](../src/error_response.ts)
**Coverage:** [Error response tests](../tests/http_errors.spec.ts)

## Acceptance criteria

- The required `error` may be any value. The mapper accepts instances of `E_ACCOUNT_KIT`, `E_ACCOUNT_KIT_CAPABILITY_DISABLED` and `E_ACCOUNT_KIT_INVALID_ACCESS_DECISION`. Other values return `null` for the host to handle. Options are `accept?`, `proof?` (`password`, `email`, `invitation` or `magicLink`) and `i18n?`. Omitted options select JSON and generic invalid-token mapping.
- The result contains `status`, `contentType`, `headers` and an `errors` body. JSON entries use `message` and can include a field. JSON:API entries use `title`. The host applies the status, content type and headers, appending `Vary` to any existing value. Responses include `Cache-Control: no-store`. Only throttled errors include `Retry-After`.
- Password screening refusals return 422 with `E_ACCOUNT_KIT_COMMON_PASSWORD`, `E_ACCOUNT_KIT_CONTEXT_PASSWORD` or `E_ACCOUNT_KIT_BREACHED_PASSWORD`. In JSON they carry the rejected field, `password` or `newPassword`. When a required breach check is unavailable, the public response is 503 with `E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE` and a message to try again.
- [Public identity mapping](REFERENCE.md#managed-request-and-response-boundary) masks internal failures as 500 `E_ACCOUNT_KIT_OPERATION_FAILED`. A post-commit failure adds `committed: true`. Delivery-only failures also follow a commit and use the generic 500 envelope. Recovery depends on the operation, and the host must avoid replaying committed mutations.

## User flow

```mermaid
flowchart TD
 A["Host catches an account operation error"] --> B["Ask Account Kit to map the error"]
 B -->|Unmapped| C["Handle the error through the host's error path"]
 B -->|Mapped| D["Apply returned status, headers and body"]
 D -->|Committed failure| E["Use operation-specific recovery"]
 D -->|Password screening unavailable| F["Report the temporary outage so the user can try again"]
 D -->|Password refused by screening| G["Ask the user to choose a different password"]
```

## Code flow

Scope: the public mapper returns a response description; the host owns logging and sending it.

```mermaid
flowchart TD
 A["Host calls accountErrorResponse with error and optional accept, proof and i18n"] --> B["mapManagedErrorResponse checks exception type"]
 B -->|Other error| C["Return null"]
 B -->|E_ACCOUNT_KIT, capability disabled or invalid access decision exception| D["mapPublicErrorIdentity selects public identity"]
 D -->|Required screening outage| H["Keep the public screening-unavailable code and status 503"]
 D -->|Other server error| I["Return operation failed with status 500 and mark delivery or post-commit failures as committed"]
 D -->|Other mapped error| J["Apply the public code rules, retaining password refusal codes"]
 H --> E["Translate errors.code, negotiate JSON or JSON:API and build headers and body"]
 I --> E
 J --> E
 E --> F["Return response description to host"]
```

**Code references:** [public mapper](../src/error_response.ts), [public identities and headers](../src/error_identity.ts), [exception definitions](../src/errors.ts), [root export](../index.ts)
