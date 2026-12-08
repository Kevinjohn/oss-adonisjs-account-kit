import type { SetupChoices, SetupDiagnostic, SetupInspection } from './types.ts'
import { hasEmailFlow, addSetupDiagnostic } from './shared.ts'

/** Guard selection and the session or token checks for the selected strategy. */
export function addAuthenticationDiagnostics(
  diagnostics: SetupDiagnostic[],
  choices: SetupChoices,
  state: SetupInspection,
  production: boolean
) {
  if (choices.managed.length && !choices.authentication)
    addSetupDiagnostic(
      diagnostics,
      'authentication',
      'Managed endpoints require one existing guard, including when login is application-owned'
    )
  if (choices.features.includes('authentication') && !choices.authentication)
    addSetupDiagnostic(
      diagnostics,
      'authentication',
      'Authentication requires a selected existing guard'
    )
  if (choices.features.includes('magicLinkLogin') && !choices.authentication)
    addSetupDiagnostic(
      diagnostics,
      'authentication',
      'Magic-link sign-in requires a selected existing guard'
    )
  if (choices.features.includes('sessionManagement') && !choices.authentication)
    addSetupDiagnostic(
      diagnostics,
      'authentication',
      'Session management requires a selected existing guard'
    )
  if (choices.features.includes('accountDeletion') && !hasEmailFlow(choices))
    addSetupDiagnostic(
      diagnostics,
      'features',
      'Account deletion sends a confirmation email; also select an email service such as passwordReset'
    )
  if (!choices.authentication) return
  const importedProvider = state.guardImportedProviders.includes(choices.authentication.guard)
  if (!state.guards.includes(choices.authentication.guard))
    addSetupDiagnostic(
      diagnostics,
      'authentication.guard',
      'Named existing guard was not found in config/auth.ts; add it yourself before activation'
    )
  else if (state.guardStrategies[choices.authentication.guard] !== choices.authentication.strategy)
    addSetupDiagnostic(
      diagnostics,
      'authentication.guard',
      'Selected guard must use the matching sessionGuard, accountKitSessionGuard or tokensGuard driver'
    )
  else if (importedProvider)
    // Setup reads config/auth.ts alone, so an imported provider's model is checked by hand.
    addSetupDiagnostic(
      diagnostics,
      'authentication.guard',
      choices.authentication.strategy === 'access_tokens'
        ? `Selected guard imports its user provider; verify it loads ${choices.user.model} with the model accessTokens provider`
        : `Selected guard imports its user provider; verify it loads ${choices.user.model}`,
      'action'
    )
  else if (state.guardModels[choices.authentication.guard] !== choices.user.model)
    addSetupDiagnostic(
      diagnostics,
      'authentication.guard',
      'Selected guard must load the selected user model through its conventional user provider'
    )
  if (
    choices.authentication.strategy === 'access_tokens' &&
    !importedProvider &&
    state.guardTokenProviders[choices.authentication.guard] !== 'accessTokens'
  )
    addSetupDiagnostic(
      diagnostics,
      'authentication.guard',
      'Selected token guard must use the model accessTokens provider'
    )
  if (choices.authentication.strategy === 'session') {
    if (production && Object.values(choices.authentication.session).some((v) => v !== true))
      addSetupDiagnostic(
        diagnostics,
        'authentication.session',
        'Production requires secure cookie, CSRF, trusted origin and persistent storage verification'
      )
  } else if (!choices.authentication.token.revocation)
    addSetupDiagnostic(
      diagnostics,
      'authentication.token.revocation',
      'Token revocation must be configured'
    )
  if (!choices.authentication.applicationRouteRevocation)
    addSetupDiagnostic(
      diagnostics,
      'authentication.applicationRouteRevocation',
      'Generated managed routes remain disabled until application-owned protected routes use the account-access middleware and revocation is verified; rerun setup with this choice true to activate',
      'action'
    )
}
