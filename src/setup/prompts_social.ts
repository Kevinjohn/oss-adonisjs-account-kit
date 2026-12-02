import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { isSocialProviderName } from '../social_providers.ts'
import type { SocialProviderName } from '../types.ts'
import type { SetupChoices } from './types.ts'

type EnabledSocial = Extract<SetupChoices['social'], { status: 'enabled' }>

type SocialSelection =
  | { kind: 'disabled' }
  | { kind: 'saved'; providers: SocialProviderName[]; previous: EnabledSocial }
  | { kind: 'explicit'; providers: SocialProviderName[]; previous?: EnabledSocial }

export async function selectSocialProviders(
  choices: SetupChoices,
  ask: (question: string) => Promise<string>
): Promise<SocialSelection> {
  const previous =
    choices.features.includes('socialAuthentication') && choices.social.status === 'enabled'
      ? choices.social
      : undefined
  const answer = await ask(
    `Social providers to prepare, comma separated (google,github; current: ${previous?.providers.join(', ') || 'none'}; none to disable)`
  )
  if (!answer)
    return previous?.providers.length
      ? { kind: 'saved', providers: previous.providers, previous }
      : { kind: 'disabled' }
  if (answer.toLowerCase() === 'none') return { kind: 'disabled' }
  const names = answer
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  if (!names.length || !names.every(isSocialProviderName))
    throw new InvalidArgumentsException('social.providers: choose from google, github')
  return { kind: 'explicit', providers: [...new Set(names)], previous }
}

/** Configure callbacks once the selected guard and route prefix are known. */
export async function collectSocialChoices(
  selection: SocialSelection,
  choices: Pick<SetupChoices, 'authentication' | 'routePrefix'>,
  saved: Pick<SetupChoices, 'authentication' | 'routePrefix'>,
  ask: (question: string) => Promise<string>,
  log: (message: string) => void
): Promise<SetupChoices['social']> {
  if (selection.kind === 'disabled')
    return { status: 'not-applicable', reason: 'Social sign-in not selected' }
  const { previous, providers } = selection
  const defaultOrigin = previous?.callbackOriginEnv ?? 'ACCOUNT_KIT_SOCIAL_ORIGIN'
  const callbackOriginEnv =
    (await ask(`Social callback origin environment name (${defaultOrigin})`)) || defaultOrigin
  const strategy = choices.authentication?.strategy
  // A saved session path embeds the route prefix, so keep it only while both are unchanged.
  const savedCallbackPath =
    strategy === saved.authentication?.strategy &&
    (strategy === 'access_tokens' || choices.routePrefix === saved.routePrefix)
      ? previous?.callbackPath
      : undefined
  const defaultCallbackPath =
    savedCallbackPath ||
    (strategy === 'access_tokens'
      ? '/auth/oauth/{provider}/callback'
      : `${choices.routePrefix}/auth/oauth/{provider}/callback`)
  const callbackPath =
    (await ask(`Social callback path with {provider} placeholder (${defaultCallbackPath})`)) ||
    defaultCallbackPath
  const credentials: EnabledSocial['credentials'] = {}
  for (const provider of providers) {
    const existing = previous?.credentials[provider]
    const defaultId = existing?.clientIdEnv ?? `${provider.toUpperCase()}_CLIENT_ID`
    const defaultSecret = existing?.clientSecretEnv ?? `${provider.toUpperCase()}_CLIENT_SECRET`
    credentials[provider] = {
      clientIdEnv:
        (await ask(`${provider} client ID environment name (${defaultId})`)) || defaultId,
      clientSecretEnv:
        (await ask(`${provider} client secret environment name (${defaultSecret})`)) ||
        defaultSecret,
    }
  }
  log('Selected providers require Ally console callbacks and deployment credentials')
  return { status: 'enabled', providers, callbackOriginEnv, callbackPath, credentials }
}
