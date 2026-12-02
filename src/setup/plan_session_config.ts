import { RuntimeException } from '@adonisjs/core/exceptions'
// Setup planning phase: wrap or retire the managed session store verification in config/session.ts.
import type { SetupChoices, SetupDiagnostic, SetupFileChange, SetupInspection } from './types.ts'
import {
  inspectDefaultExportExpression,
  getImportedBindingName,
  parseSetupSource,
} from './ts_source.ts'
import {
  E_ACCOUNT_KIT_INVALID_SETUP_SOURCE,
  E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE,
} from '../errors.ts'
import { addSetupDiagnostic } from './shared.ts'
import { inspectSessionBaseline, renderManagedSessionConfig } from './session_config.ts'
import { inspectSelectedSessionStore } from './session_diagnostics.ts'

export type SessionPlan =
  | { kind: 'missing' | 'blocked' | 'not-needed' | 'application-wrapper' }
  | { kind: 'native'; store: string }
  | { kind: 'unsupported'; name: string | null; store: string | null; configured: boolean }

export async function planSessionConfigIntegration(
  changes: SetupFileChange[],
  state: SetupInspection,
  choices: SetupChoices,
  diagnostics: SetupDiagnostic[],
  env?: NodeJS.ProcessEnv
): Promise<SessionPlan> {
  const path = 'config/session.ts'
  const previous = state.files[path]
  if (previous === undefined) return { kind: 'missing' }
  const wantsManagedSession =
    choices.managed.length > 0 && choices.authentication?.strategy === 'session'
  if (!wantsManagedSession && !previous.includes('account-kit:session-'))
    return { kind: 'not-needed' }
  try {
    const parsed = await parseSetupSource(previous)
    const baseline = await inspectSessionBaseline(parsed, state.root, wantsManagedSession, env)
    if (baseline.kind === 'edited') {
      addSetupDiagnostic(
        diagnostics,
        path,
        'The managed session integration was edited; restore its marked block or reconcile it manually before setup'
      )
      return { kind: 'blocked' }
    }
    if (baseline.kind === 'raw') {
      if (!wantsManagedSession) return { kind: 'not-needed' }
      const existingWrapper = inspectDefaultExportExpression(parsed)?.expression
      const wrapperBinding = getImportedBindingName(
        parsed,
        '@kevinjohn/adonisjs-account-kit/http',
        'protectManagedSessionConfig'
      )
      if (
        wrapperBinding &&
        existingWrapper &&
        parsed.ts.isCallExpression(existingWrapper) &&
        parsed.ts.isIdentifier(existingWrapper.expression) &&
        existingWrapper.expression.text === wrapperBinding
      )
        return { kind: 'application-wrapper' }
    }
    const base = baseline.kind === 'managed' ? baseline.base : previous
    const native = baseline.inspected
    const choice =
      native?.selected || !wantsManagedSession
        ? null
        : await inspectSelectedSessionStore(parsed, state.root, env)
    if (!wantsManagedSession || native?.selected) {
      const content =
        wantsManagedSession && native
          ? renderManagedSessionConfig(
              base,
              native,
              baseline.kind === 'managed' ? baseline.importAt : 0
            )
          : base
      changes.push({
        path,
        action: previous === content ? 'unchanged' : 'update',
        expected: previous,
        content,
        reason: wantsManagedSession
          ? 'Verify the selected server-side session store before issuing managed credentials'
          : 'Retire the setup-owned managed session verification wrapper',
      })
    }
    return native?.selected
      ? { kind: 'native', store: native.selected.kind }
      : {
          kind: 'unsupported',
          name: native?.selectedName ?? choice?.name ?? null,
          store: native?.selectedKind ?? choice?.kind ?? null,
          configured: choice?.configured ?? false,
        }
  } catch (error) {
    if (error instanceof E_ACCOUNT_KIT_INVALID_SETUP_SOURCE)
      addSetupDiagnostic(
        diagnostics,
        path,
        `Setup cannot inspect ${path}; fix its TypeScript errors first`
      )
    else if (
      error instanceof E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE ||
      error instanceof RuntimeException
    )
      addSetupDiagnostic(
        diagnostics,
        path,
        'Inspect the selected session environment assignment and file path; only a direct native store name is supported'
      )
    else throw error
    return { kind: 'blocked' }
  }
}
