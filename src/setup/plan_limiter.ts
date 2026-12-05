// Setup planning phase: limiter store diagnostics.
import type { SetupInspection, SetupDiagnostic } from './types.ts'
import { addSetupDiagnostic } from './shared.ts'
import { inspectLimiterConfiguration } from './config_inspection.ts'

export async function planLimiter(
  state: SetupInspection,
  diagnostics: SetupDiagnostic[],
  env?: NodeJS.ProcessEnv,
  production = false
): Promise<void> {
  const limiter = await inspectLimiterConfiguration(
    state.files['config/limiter.ts'] ?? '',
    state.root,
    env
  )
  if (limiter.status === 'invalid')
    addSetupDiagnostic(
      diagnostics,
      'config/limiter.ts',
      'Configure @adonisjs/limiter with pnpm exec node ace configure @adonisjs/limiter; config/limiter.ts needs an actual selected store in its exported defineConfig'
    )
  else if (limiter.status === 'unresolved')
    addSetupDiagnostic(
      diagnostics,
      'config/limiter.ts',
      'Selected limiter store is unresolved; use a direct literal or a resolvable environment assignment before activation'
    )
  else if (limiter.status === 'valid' && production && limiter.store === 'memory')
    addSetupDiagnostic(
      diagnostics,
      'config/limiter.ts',
      'Production rate limiting should use a shared limiter store (database or redis); the memory store is per-process and resets on restart',
      'action'
    )
}
