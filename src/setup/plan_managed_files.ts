import type { SetupChoices, SetupFileChange, SetupInspection, SetupDiagnostic } from './types.ts'
import { addSetupDiagnostic } from './shared.ts'
import { recordOwnedChange } from './changes.ts'
import {
  generateDisabledRoutesSource,
  resolveRouteSource,
  generateManagedGuardSource,
  generateAccessMiddlewareSource,
  generateProofHeadersMiddlewareSource,
} from './generated_sources.ts'

import { retiredAccessMiddlewareSource, retiredManagedGuardSource } from './generated_http.ts'
import { hasValidOwnedFileMarker, stampOwnedFile } from './owned_file_marker.ts'

export function planManagedFiles(
  choices: SetupChoices,
  state: SetupInspection,
  diagnostics: SetupDiagnostic[],
  changes: SetupFileChange[],
  priorGenerated: SetupChoices | null,
  retainedChoices: SetupChoices | null
): void {
  const guard = 'app/services/account_kit_guard.ts'
  const access = 'app/middleware/account_kit_access_middleware.ts'
  const retiredGuards = [
    retiredManagedGuardSource('session'),
    retiredManagedGuardSource('access_tokens'),
  ]
  const authFiles = [
    {
      path: guard,
      generate: generateManagedGuardSource,
      retired: retiredGuards,
      reason: 'Adapt the selected existing AdonisJS guard',
    },
    {
      path: access,
      generate: generateAccessMiddlewareSource,
      retired: [retiredAccessMiddlewareSource],
      reason: 'Offer the same account revision and restriction gate to application-owned routes',
    },
  ]
  if (
    choices.authentication &&
    (choices.managed.length ||
      state.files[guard] !== undefined ||
      state.files[access] !== undefined)
  ) {
    for (const { path, generate, retired, reason } of authFiles) {
      const existing = state.files[path]
      recordOwnedChange(
        changes,
        state,
        path,
        generate(choices),
        retired.includes(existing)
          ? existing
          : priorGenerated?.authentication
            ? generate(priorGenerated)
            : null,
        reason
      )
    }
  } else if (!choices.authentication) {
    for (const { path, generate, retired } of authFiles) {
      const existing = state.files[path]
      const stampedRetired = retired.map((body) => stampOwnedFile(path, body))
      if (existing === undefined || retired.includes(existing) || stampedRetired.includes(existing))
        continue
      const field = path === access ? 'authentication.retirement' : path
      const owned =
        hasValidOwnedFileMarker(path, existing) ||
        (priorGenerated?.authentication !== undefined &&
          priorGenerated.authentication !== null &&
          generate(priorGenerated) === existing)
      if (!owned) {
        addSetupDiagnostic(
          diagnostics,
          field,
          'Review application-owned routes that still call this guard or middleware and reconcile them after authentication retirement',
          'action'
        )
        continue
      }
      const guardStrategy =
        priorGenerated?.authentication?.strategy ??
        (existing.includes("strategy: 'access_tokens'") ||
        existing.includes('strategy: "access_tokens"')
          ? 'access_tokens'
          : 'session')
      const content =
        path === guard ? retiredManagedGuardSource(guardStrategy) : retiredAccessMiddlewareSource
      recordOwnedChange(
        changes,
        state,
        path,
        content,
        existing,
        'Retire the setup-owned authentication integration while preserving its export'
      )
      addSetupDiagnostic(
        diagnostics,
        field,
        'Update application-owned routes that still call this retired authentication integration',
        'action'
      )
    }
  }
  if (choices.managed.length && choices.authentication) {
    recordOwnedChange(
      changes,
      state,
      'start/account_kit_routes.ts',
      resolveRouteSource(choices),
      state.existingChoices?.authentication && state.existingChoices.managed.length
        ? resolveRouteSource(state.existingChoices)
        : retainedChoices
          ? generateDisabledRoutesSource(retainedChoices)
          : null,
      'Mount selected maintained endpoints through the existing guard'
    )
  } else if (state.existingChoices?.managed.length && state.existingChoices.authentication) {
    recordOwnedChange(
      changes,
      state,
      'start/account_kit_routes.ts',
      generateDisabledRoutesSource(state.existingChoices),
      resolveRouteSource(state.existingChoices),
      'Retire the managed route mount without changing application routes or account data'
    )
  }
  if (
    choices.managed.length ||
    state.files['app/middleware/account_kit_proof_headers_middleware.ts']
  ) {
    recordOwnedChange(
      changes,
      state,
      'app/middleware/account_kit_proof_headers_middleware.ts',
      generateProofHeadersMiddlewareSource(choices),
      state.existingChoices ? generateProofHeadersMiddlewareSource(state.existingChoices) : null,
      'Protect proof responses before parser and CSRF failures'
    )
  }
}
