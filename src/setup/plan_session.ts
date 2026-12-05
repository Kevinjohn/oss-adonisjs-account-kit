// Setup planning phase: Shield CSRF and session store diagnostics for managed session guards.
import type { SetupChoices, SetupInspection, SetupDiagnostic } from './types.ts'
import { addSetupDiagnostic } from './shared.ts'
import { inspectShieldCsrfSetting } from './config_inspection.ts'
import type { SessionPlan } from './plan_session_config.ts'

export async function planSession(
  choices: SetupChoices,
  state: SetupInspection,
  diagnostics: SetupDiagnostic[],
  selection: SessionPlan,
  production = false
): Promise<void> {
  if (choices.authentication?.strategy !== 'session') return
  const shieldConfig = state.files['config/shield.ts']
  const csrf = shieldConfig
    ? await inspectShieldCsrfSetting(shieldConfig)
    : {
        enabled: 'missing' as const,
        exceptRoutes: 'none' as const,
        methods: { kind: 'covered' as const },
      }
  if (csrf.enabled === 'missing' || csrf.enabled === 'false')
    addSetupDiagnostic(
      diagnostics,
      'config/shield.ts',
      'Session managed POSTs require configured Shield CSRF protection'
    )
  else {
    if (csrf.enabled === 'dynamic')
      addSetupDiagnostic(
        diagnostics,
        'config/shield.ts',
        'Verify that Shield csrf.enabled resolves true at runtime for the selected session guard',
        'action'
      )
    if (csrf.exceptRoutes === 'configured')
      addSetupDiagnostic(
        diagnostics,
        'config/shield.ts',
        'Verify that Shield csrf.exceptRoutes does not exclude managed Account Kit write routes',
        'action'
      )
    else if (csrf.exceptRoutes === 'dynamic')
      addSetupDiagnostic(
        diagnostics,
        'config/shield.ts',
        'Shield csrf.exceptRoutes is dynamic and cannot be verified statically; confirm it does not exclude managed Account Kit write routes',
        'action'
      )
    if (csrf.methods.kind === 'missing-methods')
      addSetupDiagnostic(
        diagnostics,
        'config/shield.ts',
        `Shield csrf.methods omits ${csrf.methods.missing.join(', ')}; include all write methods so managed Account Kit writes stay CSRF-protected`,
        'action'
      )
    else if (csrf.methods.kind === 'dynamic')
      addSetupDiagnostic(
        diagnostics,
        'config/shield.ts',
        'Shield csrf.methods is dynamic and cannot be verified statically; confirm it covers POST, PUT, PATCH and DELETE',
        'action'
      )
  }
  const path = 'config/session.ts'
  if (selection.kind === 'missing')
    addSetupDiagnostic(
      diagnostics,
      path,
      'Session guard requires configured cookie and session storage'
    )
  else if (selection.kind === 'application-wrapper')
    addSetupDiagnostic(
      diagnostics,
      path,
      production
        ? 'Production session storage must be a verified persistent server-side store'
        : 'Verify the existing application-owned session protection wrapper before enabling managed session routes',
      production ? 'error' : 'action'
    )
  else if (selection.kind === 'native' || selection.kind === 'unsupported') {
    if (selection.store === 'cookie')
      addSetupDiagnostic(
        diagnostics,
        path,
        'Cookie-only sessions cannot enforce logout replay protection; select a server-side session store'
      )
    else if (production && selection.store === 'memory')
      addSetupDiagnostic(
        diagnostics,
        path,
        'Production requires a persistent shared session store; selected memory storage cannot satisfy persistentStore verification'
      )
    else if (
      selection.kind === 'unsupported' &&
      selection.name &&
      !selection.store &&
      !selection.configured
    )
      addSetupDiagnostic(
        diagnostics,
        path,
        'Selected session store is not configured in config/session.ts'
      )
    else if (selection.kind === 'unsupported')
      addSetupDiagnostic(
        diagnostics,
        path,
        'The selected session factory must be an inspected native database or development memory store; custom or unresolved selections need a truthful application-owned protectManagedSessionConfig wrapper'
      )
    if (
      selection.store === 'database' &&
      !state.migrationNames.some((name) => /session/i.test(name))
    )
      addSetupDiagnostic(
        diagnostics,
        path,
        'Database session storage requires an application session-table migration and a verified applied table',
        'action'
      )
  }
}
