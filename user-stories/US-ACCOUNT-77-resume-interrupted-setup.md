# US-ACCOUNT-77 — Resume an interrupted guided setup

As an application operator, I want to finish applying the same reviewed choices after an interruption so that the generated files and saved setup choices describe the same installation.

**Status:** Operator
**Access:** Requires filesystem access and confirmation that any earlier setup process has stopped.
**Entry:** After a partial apply, rerun `node ace account-kit:setup --input=config/account_kit_setup.pending.json --apply`, or accept the recorded choices in the interactive wizard.
**Documentation:** [A repeated run can recover from interruption](../docs/guide/how-setup-works.md#a-repeated-run-can-recover-from-interruption)
**Source:** [Apply and lock handling](../src/setup/apply.ts), [choice loading](../commands/setup.ts), [pending choices check](../src/setup/plan.ts)
**Coverage:** [Apply tests](../tests/setup_apply.spec.ts), [setup command tests](../tests/setup_command.spec.ts)

## Acceptance criteria

- The apply lock coordinates setup processes. Inspect a leftover lock before removing it and confirm the process has stopped. If an apply is superseded manually, restore the files it wrote before deleting the pending choices.
- The pending record holds the target choices. A plan for different choices, including `--check` when its saved choices differ, reports the pending record as a blocking diagnostic. Interactive setup starts from the pending choices when available.
- On retry, accept files that already match, recheck preconditions and migration destinations under the lock, and publish the remaining compatible writes. Saved choices are published last. A clean completion removes the pending record and lock.
- A failure during publication may report already written paths. A failure during cleanup can occur after publication completed; inspect the reported state before rerunning.

## User flow

```mermaid
flowchart TD
  A["Setup apply was interrupted or reported a cleanup failure"] --> B["Inspect the reported writes, pending choices and any leftover lock"]
  B --> C{"Is an apply still running?"}
  C -->|Yes| D["Wait for the running apply"]
  C -->|No| E{"Finish the recorded choices?"}
  E -->|Yes| F["Review the same choices and rerun apply"]
  E -->|Abandon| G["Restore written files, then remove the pending record"]
  F -->|Conflict or failure| H["Inspect diagnostics and resulting state"]
  F -->|Complete| I["Confirm saved choices and rerun the read-only setup check"]
```

## Code flow

```mermaid
flowchart TD
  A["inspectSetup reads saved and pending choices"] --> B["SetupAccountKit loads explicit input or uses pending choices to seed the interview"]
  B --> C{"planParsedSetup accepts chosen input and file state?"}
  C -->|No| X["Report differing pending choices or another blocking diagnostic"]
  C -->|Yes| D["applySetup checks files, acquires the exclusive lock and rechecks files and migration destinations"]
  D -->|Conflict| X
  D -->|Ready| E["Record pending target; skip identical files and publish compatible changes"]
  E -->|Success| F["Publish saved choices last and attempt to remove the pending record"]
  E -->|Interrupted with writes| G["Keep the pending target"]
  E -->|Fails before writing| W["Remove the new pending record if there was no earlier pending apply"]
  F --> H["Attempt to close and remove the lock"]
  G --> H
  W --> H
  H -->|Interrupted with writes| J["Throw E_ACCOUNT_KIT_SETUP_APPLY_INTERRUPTED with written paths"]
  H -->|Published with cleanup failure| K["Report cleanup failure separately"]
  H -->|Failure before writes| Y["Propagate setup or cleanup error"]
  H -->|Published and cleaned up| L["Return written paths"]
```

**Code references:** [inspection](../src/setup/inspect.ts), [command mode handling](../commands/setup.ts), [plan](../src/setup/plan.ts), [publication and recovery](../src/setup/apply.ts)
