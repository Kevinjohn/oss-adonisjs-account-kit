import type { SetupChoices } from './types.ts'
import { planManagedRoutes, type ExistingRoute, type ManagedRoute } from '../http/routes.ts'

export function listManagedExclusions(choices: SetupChoices): ManagedRoute['name'][] {
  return [
    ...new Set([
      ...(choices.managedExcept ?? []),
      ...(choices.managed.includes('registration') && choices.policy.registration === 'application'
        ? (['auth.signup'] as const)
        : []),
      ...(choices.social.status === 'enabled' &&
      choices.managed.includes('socialAuthentication') &&
      choices.policy.registration === 'application'
        ? (['auth.oauth.registration'] as const)
        : []),
    ]),
  ]
}

export function planSelectedManagedRoutes(
  choices: SetupChoices,
  existing: readonly ExistingRoute[] = []
): ManagedRoute[] {
  if (!choices.managed.length || !choices.authentication) return []
  return planManagedRoutes(
    {
      prefix: choices.routePrefix,
      strategy: choices.authentication.strategy,
      enabled: choices.managed,
      except: listManagedExclusions(choices),
    },
    existing
  )
}
