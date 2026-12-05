import {
  unverifiedActionNames,
  type SetupChoices,
  type SetupFileChange,
  type SetupInspection,
} from './types.ts'

export { generateEnvironmentTemplate } from './generated_sources.ts'
export { migrationContent, requireMigrationTemplatePath } from './migration_source.ts'

export const savedSetupChoicesPath = 'config/account_kit_setup.json'

/** The choices an unfinished apply is publishing; setup deletes it once the saved choices are written. */
export const pendingSetupChoicesPath = 'config/account_kit_setup.pending.json'

/**
 * The persisted form of the saved and pending choices files. The default completion mode is
 * omitted so Account Kit 0.16.0, which rejects that field, can still read the file, and
 * `policy.unverifiedActions` always writes all three actions because 0.16.0 requires the key.
 */
export function serializeSetupChoices(choices: SetupChoices): string {
  const policy = {
    ...choices.policy,
    unverifiedActions: [...unverifiedActionNames],
  }
  if (policy.emailVerificationCompletionMode === 'set-password')
    delete policy.emailVerificationCompletionMode
  return `${JSON.stringify({ ...choices, policy }, null, 2)}\n`
}

export function addChange(
  changes: SetupFileChange[],
  state: SetupInspection,
  path: string,
  content: string,
  reason: string
) {
  const existing = state.files[path]
  changes.push({
    path,
    action: existing === undefined ? 'create' : existing === content ? 'unchanged' : 'conflict',
    content,
    reason,
  })
}

export function recordOwnedChange(
  changes: SetupFileChange[],
  state: SetupInspection,
  path: string,
  content: string,
  oldGenerated: string | null,
  reason: string
) {
  const existing = state.files[path]
  changes.push({
    path,
    action:
      existing === undefined
        ? 'create'
        : existing === content
          ? 'unchanged'
          : oldGenerated !== null && existing === oldGenerated
            ? 'update'
            : 'conflict',
    expected: existing,
    content,
    reason,
  })
}
