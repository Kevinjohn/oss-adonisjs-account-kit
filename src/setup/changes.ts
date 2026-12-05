import type { SetupChoices, SetupFileChange, SetupInspection } from './types.ts'
import {
  hasValidOwnedFileMarker,
  parseOwnedFileMarker,
  stampOwnedFile,
  stripOwnedFileMarker,
} from './owned_file_marker.ts'

export { generateEnvironmentTemplate } from './generated_sources.ts'
export { migrationContent, requireMigrationTemplatePath } from './migration_source.ts'

export const savedSetupChoicesPath = 'config/account_kit_setup.json'

/** The choices an unfinished apply is publishing; setup deletes it once the saved choices are written. */
export const pendingSetupChoicesPath = 'config/account_kit_setup.pending.json'

/**
 * The persisted form of the saved and pending choices files. The default completion mode is
 * omitted so Account Kit 0.16.0, which rejects that field, can still read the file.
 */
export function serializeSetupChoices(choices: SetupChoices): string {
  const policy = { ...choices.policy }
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
  const stamped = stampOwnedFile(path, content)
  const existing = state.files[path]
  let action: SetupFileChange['action']
  if (existing === undefined) {
    action = 'create'
  } else if (existing === stamped) {
    action = 'unchanged'
  } else if (hasValidOwnedFileMarker(path, existing)) {
    action = 'update'
  } else if (parseOwnedFileMarker(path, existing) !== null) {
    action = 'conflict'
  } else if (
    existing === stripOwnedFileMarker(path, stamped) ||
    (oldGenerated !== null && existing === stripOwnedFileMarker(path, oldGenerated))
  ) {
    action = 'update'
  } else {
    action = 'conflict'
  }
  changes.push({
    path,
    action,
    expected: existing,
    content: stamped,
    reason,
  })
}
