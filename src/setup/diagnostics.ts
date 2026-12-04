import { requireTrustedOrigin } from '../action_urls.ts'
import type { SetupDiagnostic } from './types.ts'

/** Selected environment values read from the process or the application's `.env` files. */
export type SelectedSetupOrigins = {
  values: Record<string, string | null>
  errors: Record<string, { message: string; indirect: boolean }>
}

export const envName = /^[A-Z][A-Z0-9_]*$/

export const sqlName = /^[A-Za-z_][A-Za-z0-9_]*$/

export const routePrefix = /^\/[A-Za-z0-9/_-]*$/

export function addSetupDiagnostic(
  diagnostics: SetupDiagnostic[],
  field: string,
  message: string,
  severity: SetupDiagnostic['severity'] = 'error'
) {
  diagnostics.push({ field, message, severity })
}

interface OriginDiagnosticOptions {
  production: boolean
  env?: NodeJS.ProcessEnv
  resolvedValue?: string | null
  resolutionError?: { message: string; indirect: boolean }
}

export function addOriginDiagnostics(
  diagnostics: SetupDiagnostic[],
  field: string,
  variable: string,
  { production, env = {}, resolvedValue, resolutionError }: OriginDiagnosticOptions
) {
  if (!envName.test(variable)) {
    addSetupDiagnostic(
      diagnostics,
      field,
      'Use an uppercase environment variable name, not a URL or secret'
    )
    return
  }
  if (resolutionError?.indirect) {
    addSetupDiagnostic(
      diagnostics,
      field,
      `${variable} refers to other values, so setup cannot check it before the application starts. Confirm it resolves to a trusted HTTP(S) origin.`,
      'action'
    )
    return
  }
  if (resolutionError) {
    addSetupDiagnostic(
      diagnostics,
      field,
      `${variable} could not be inspected safely: ${resolutionError.message}. Use one direct value assignment.`
    )
    return
  }
  const value = resolvedValue === undefined ? env[variable] : resolvedValue
  if (!value) {
    addSetupDiagnostic(
      diagnostics,
      field,
      `${variable} must be set before readiness can pass`,
      'action'
    )
    return
  }
  try {
    requireTrustedOrigin(value, production ? 'production' : 'development')
  } catch (error) {
    addSetupDiagnostic(
      diagnostics,
      field,
      `${variable}: ${(error as Error).message.replace('account_kit: ', '')}`
    )
  }
}
