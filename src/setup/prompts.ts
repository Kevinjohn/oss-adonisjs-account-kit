import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
// Interactive setup questionnaire: turns prompt answers into SetupChoices.
import { buildDefaultSetupChoices } from './defaults.ts'
import {
  emailVerificationCompletionModes,
  featureNames,
  guardStrategies,
  mailDeliveries,
  mailIntegrations,
  registrationAvailabilities,
  setupModes,
  unverifiedActionNames,
  userAdapters,
  userIdTypes,
  type SetupChoices,
  type SetupFeature,
} from './types.ts'
import { collectSocialChoices, selectSocialProviders } from './prompts_social.ts'
import { emailDestinations, hasEmailFlow } from './mail_flow.ts'
import { planSelectedManagedRoutes } from './shared.ts'
import { parseRegistrationFields, requireSetupChoices } from './parse.ts'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../password.ts'

function list(value: string): string[] {
  return value
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
}

function requireSelectedOptions<const T extends string>(
  value: string,
  field: string,
  options: readonly T[]
): T[] {
  const names = list(value)
  if (names.some((name) => !options.includes(name as T)))
    throw new InvalidArgumentsException(`${field}: choose from ${options.join(', ')}`)
  return names as T[]
}

function answerChoice<const T extends string>(
  value: string,
  field: string,
  options: readonly T[],
  fallback: T
): T {
  const answer = value.trim()
  if (!answer) return fallback
  if (!options.includes(answer as T))
    throw new InvalidArgumentsException(`${field}: choose from ${options.join(', ')}`)
  return answer as T
}

type RouteSelection = { kind: 'services' } | { kind: 'managed'; exclusions: 'saved' | 'explicit' }

function numberAnswer(value: string, field: string, min: number, max: number): number {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < min || number > max)
    throw new InvalidArgumentsException(`${field}: enter a whole number from ${min} to ${max}`)
  return number
}

export async function collectSetupChoices(
  askRaw: (question: string) => Promise<string>,
  log: (message: string) => void,
  initialChoices?: SetupChoices
): Promise<SetupChoices> {
  // Every answer is trimmed, so a blank or whitespace answer keeps the current value everywhere.
  const ask = async (question: string) => {
    const answer = await askRaw(question)
    return answer.trim()
  }
  const hasSavedChoices = initialChoices !== undefined
  const choices = requireSetupChoices(structuredClone(initialChoices ?? buildDefaultSetupChoices()))
  const saved = { routePrefix: choices.routePrefix, authentication: choices.authentication }
  const promptForConfirmation = async (question: string, fallback = false) => {
    const input = await ask(question)
    const answer = input.trim().toLowerCase()
    if (answer && !['yes', 'y', 'no', 'n'].includes(answer))
      throw new InvalidArgumentsException(`${question}: choose yes or no`)
    if (!answer) return fallback
    return answer === 'yes' || answer === 'y'
  }
  choices.mode = answerChoice(
    await ask(`Consumption mode (managed/services; current: ${choices.mode})`),
    'mode',
    setupModes,
    choices.mode
  )
  const enabledServices = await ask(
    `Enabled services, comma separated (${featureNames.join(', ')}; current: ${choices.features.join(', ')})`
  )
  const selectedFeatures = requireSelectedOptions(
    enabledServices || choices.features.join(','),
    'features',
    featureNames
  )
  choices.features = selectedFeatures
  const social = await selectSocialProviders(choices, ask)
  const requestedRegistration = selectedFeatures.includes('registration')
  const selectedGroups =
    social.kind === 'disabled'
      ? selectedFeatures.filter((feature) => feature !== 'socialAuthentication')
      : selectedFeatures
  choices.features = [...selectedGroups]
  if (social.kind !== 'disabled') {
    const requirements = [
      'socialAuthentication',
      'registration',
      'emailVerification',
      'passwordReset',
    ] as const
    const missing = requirements.filter((feature) => !choices.features.includes(feature))
    choices.features.push(...missing)
    const prerequisites = missing.filter((feature) => feature !== 'socialAuthentication')
    if (prerequisites.length)
      log(`Social sign-in also requires these services: ${prerequisites.join(', ')}`)
  }
  // Selecting social sign-in can enable the registration service while ordinary signup stays closed.
  if (!requestedRegistration && choices.policy.registration === 'open')
    choices.policy.registration = 'closed'
  const registrationFieldsApplicable = (
    ['registration', 'invitations', 'emailPasswordManagement', 'socialAuthentication'] as const
  ).some((feature) => choices.features.includes(feature))
  const verificationEnabled = choices.features.includes('emailVerification')
  if (!verificationEnabled) {
    choices.policy.verificationRequired = false
    choices.policy.unverifiedActions = []
    if (choices.policy.emailVerificationCompletionMode === 'confirm-only')
      delete choices.policy.emailVerificationCompletionMode
  }
  let routes: RouteSelection
  if (choices.mode === 'services') {
    choices.managed = []
    choices.managedExcept = []
    routes = { kind: 'services' }
  } else {
    const groups = await ask(
      `Managed endpoint groups, comma separated (current: ${choices.managed.join(', ') || 'none'})`
    )
    choices.managed = requireSelectedOptions(
      groups ||
        (hasSavedChoices
          ? choices.managed.filter((feature) => selectedGroups.includes(feature))
          : selectedGroups
        ).join(','),
      'managed',
      featureNames
    )
    if (social.kind === 'disabled')
      choices.managed = choices.managed.filter((feature) => feature !== 'socialAuthentication')
    else if (social.kind === 'explicit' && !choices.managed.includes('socialAuthentication'))
      choices.managed.push('socialAuthentication')
    const excluded = await ask(
      `Managed endpoint exclusions, comma separated (current: ${choices.managedExcept?.join(', ') || 'none'}; blank to keep, none to remove)`
    )
    routes = { kind: 'managed', exclusions: excluded ? 'explicit' : 'saved' }
    if (excluded.toLowerCase() === 'none') choices.managedExcept = []
    else if (excluded)
      choices.managedExcept = list(excluded) as NonNullable<SetupChoices['managedExcept']>
    choices.routePrefix =
      (await ask(`Managed route prefix (${choices.routePrefix})`)) || choices.routePrefix
  }
  choices.user.model =
    (await ask(`User model import (${choices.user.model})`)) || choices.user.model
  choices.user.table = (await ask(`User table (${choices.user.table})`)) || choices.user.table
  choices.user.adapter = answerChoice(
    await ask(`User adapter (lucid/custom; current: ${choices.user.adapter})`),
    'user.adapter',
    userAdapters,
    choices.user.adapter
  )
  choices.user.idType = answerChoice(
    await ask(`Physical id type (integer/string/uuid; current: ${choices.user.idType})`),
    'user.idType',
    userIdTypes,
    choices.user.idType
  )
  const guardServices: SetupFeature[] = [
    'authentication',
    'magicLinkLogin',
    'sessionManagement',
    'socialAuthentication',
  ]
  if (
    choices.managed.length ||
    guardServices.some((feature) => choices.features.includes(feature))
  ) {
    const previous = saved.authentication
    const currentStrategy = previous?.strategy ?? 'session'
    const strategy = answerChoice(
      await ask(`Existing guard strategy (session/access_tokens; current: ${currentStrategy})`),
      'authentication.strategy',
      guardStrategies,
      currentStrategy
    )
    const defaultGuard =
      previous?.strategy === strategy ? previous.guard : strategy === 'session' ? 'web' : 'api'
    const guard = (await ask(`Existing guard name (${defaultGuard})`)) || defaultGuard
    const revocation = previous?.applicationRouteRevocation ?? false
    if (strategy === 'session') {
      const session = previous?.session ?? {
        secureCookie: false,
        csrf: false,
        originChecked: false,
        persistentStore: false,
      }
      choices.authentication = {
        strategy,
        guard,
        session: {
          secureCookie: await promptForConfirmation(
            `Secure session cookie configured? (yes/no; current: ${session.secureCookie ? 'yes' : 'no'})`,
            session.secureCookie
          ),
          csrf: await promptForConfirmation(
            `Shield CSRF protection configured? (yes/no; current: ${session.csrf ? 'yes' : 'no'})`,
            session.csrf
          ),
          originChecked: await promptForConfirmation(
            `Trusted origin and proxy configuration verified? (yes/no; current: ${session.originChecked ? 'yes' : 'no'})`,
            session.originChecked
          ),
          persistentStore: await promptForConfirmation(
            `Persistent session storage verified? (yes/no; current: ${session.persistentStore ? 'yes' : 'no'})`,
            session.persistentStore
          ),
        },
        applicationRouteRevocation: revocation,
      }
    } else {
      const token = previous?.token ?? { revocation: false, lifetime: '1h', abilities: [] }
      choices.authentication = {
        strategy,
        guard,
        token: {
          revocation: await promptForConfirmation(
            `Token revocation configured? (yes/no; current: ${token.revocation ? 'yes' : 'no'})`,
            token.revocation
          ),
          lifetime: (await ask(`Token lifetime (${token.lifetime})`)) || token.lifetime,
          abilities: list(
            (await ask(
              `Token abilities, comma separated (${token.abilities.join(', ') || 'none'})`
            )) || token.abilities.join(',')
          ),
        },
        applicationRouteRevocation: revocation,
      }
    }
    choices.authentication.applicationRouteRevocation = await promptForConfirmation(
      `Application-owned protected routes use account revision checks? (yes/no; current: ${revocation ? 'yes' : 'no'})`,
      revocation
    )
  } else {
    choices.authentication = null
    choices.policy.accessRestrictionHook = false
  }
  if (!choices.features.includes('invitations')) choices.policy.invitationPermissionHook = false
  if (hasEmailFlow(choices)) {
    choices.mail.integration = answerChoice(
      await ask(
        `Delivery integration (custom/adonisjs-mail; current: ${choices.mail.integration})`
      ),
      'mail.integration',
      mailIntegrations,
      choices.mail.integration
    )
    choices.mail.delivery = answerChoice(
      await ask(`Delivery guarantee (best-effort/durable; current: ${choices.mail.delivery})`),
      'mail.delivery',
      mailDeliveries,
      choices.mail.delivery
    )
    choices.mail.durableWorkerVerified =
      choices.mail.delivery === 'durable' &&
      (await promptForConfirmation(
        `Application queue worker, retries and terminal failures verified? (yes/no; current: ${choices.mail.durableWorkerVerified ? 'yes' : 'no'})`,
        choices.mail.durableWorkerVerified
      ))
    if (choices.mail.integration === 'adonisjs-mail') {
      choices.mail.senderEnv =
        (await ask(
          `Mail sender environment name (${choices.mail.senderEnv ?? 'ACCOUNT_KIT_MAIL_FROM'})`
        )) ||
        choices.mail.senderEnv ||
        'ACCOUNT_KIT_MAIL_FROM'
      choices.mail.transportEnv =
        (await ask(
          `Mail transport environment name (${choices.mail.transportEnv ?? 'MAIL_MAILER'})`
        )) ||
        choices.mail.transportEnv ||
        'MAIL_MAILER'
    } else {
      choices.mail.senderEnv = null
      choices.mail.transportEnv = null
    }
    choices.mail.appName =
      (await ask(`Application name (${choices.mail.appName})`)) || choices.mail.appName
    choices.mail.backendOriginEnv =
      (await ask(`Trusted backend origin environment name (${choices.mail.backendOriginEnv})`)) ||
      choices.mail.backendOriginEnv
    const frontendOriginEnv = await ask(
      `Trusted frontend origin environment name (${choices.mail.frontendOriginEnv})`
    )
    choices.mail.frontendOriginEnv = frontendOriginEnv.trim() || choices.mail.frontendOriginEnv
    const requiredDestinations = new Set(
      choices.features
        .map((feature) => emailDestinations[feature])
        .filter((destination): destination is NonNullable<typeof destination> =>
          Boolean(destination)
        )
    )
    const defaultDestinations = {
      ...buildDefaultSetupChoices().mail.destinations,
      invitation: 'account/invitation',
      magicLink: 'account/magic-link',
    }
    for (const name of requiredDestinations)
      choices.mail.destinations[name] ??= defaultDestinations[name]
    choices.mail.destinations = Object.fromEntries(
      Object.entries(choices.mail.destinations).filter(([name]) =>
        requiredDestinations.has(name as keyof typeof choices.mail.destinations)
      )
    ) as SetupChoices['mail']['destinations']
    for (const [name, value] of Object.entries(choices.mail.destinations)) {
      if (!requiredDestinations.has(name as keyof typeof choices.mail.destinations)) continue
      choices.mail.destinations[name as keyof typeof choices.mail.destinations] =
        (await ask(`${name} relative frontend path (${value})`)) || value
    }
  } else {
    choices.mail = buildDefaultSetupChoices().mail
  }
  if (choices.features.includes('registration')) {
    choices.policy.registration = answerChoice(
      await ask(
        `Registration policy (open/closed/application; current: ${choices.policy.registration})`
      ),
      'policy.registration',
      registrationAvailabilities,
      choices.policy.registration
    )
  }
  const minLength = await ask(`New-password minimum length (${choices.policy.password.minLength})`)
  if (minLength)
    choices.policy.password.minLength = numberAnswer(
      minLength,
      'policy.password.minLength',
      MIN_PASSWORD_LENGTH,
      MAX_PASSWORD_LENGTH
    )
  const maxLength = await ask(
    `New-password maximum length (${choices.policy.password.maxLength ?? 'none'}; blank to keep, none to remove)`
  )
  if (maxLength.trim().toLowerCase() === 'none') choices.policy.password.maxLength = null
  else if (maxLength)
    choices.policy.password.maxLength = numberAnswer(
      maxLength,
      'policy.password.maxLength',
      choices.policy.password.minLength,
      MAX_PASSWORD_LENGTH
    )
  for (const key of ['letters', 'mixedCase', 'numbers', 'symbols'] as const)
    choices.policy.password[key] = await promptForConfirmation(
      `Require password ${key}? (yes/no; current: ${choices.policy.password[key] ? 'yes' : 'no'})`,
      choices.policy.password[key]
    )
  const minScore = await ask(
    `Password strength score (0-4; current: ${choices.policy.password.minScore})`
  )
  if (minScore)
    choices.policy.password.minScore = numberAnswer(minScore, 'policy.password.minScore', 0, 4)
  if (verificationEnabled) {
    choices.policy.verificationRequired = await promptForConfirmation(
      'Require verified email for account access? (yes/no)',
      choices.policy.verificationRequired
    )
    const unverifiedActions = await ask(
      `Allowed actions before verification (logout,verificationResend,passwordReset; current: ${choices.policy.unverifiedActions.join(', ')})`
    )
    choices.policy.unverifiedActions = requireSelectedOptions(
      unverifiedActions.trim() || choices.policy.unverifiedActions.join(','),
      'policy.unverifiedActions',
      unverifiedActionNames
    )
    const currentCompletionMode = choices.policy.emailVerificationCompletionMode ?? 'set-password'
    const completionModeAnswer = await ask(
      `Email verification completion mode (set-password: activation sets/replaces password and revokes prior sessions; confirm-only: activation confirms email without changing password or revoking sessions; current: ${currentCompletionMode})`
    )
    if (completionModeAnswer || choices.policy.emailVerificationCompletionMode !== undefined) {
      choices.policy.emailVerificationCompletionMode = answerChoice(
        completionModeAnswer,
        'policy.emailVerificationCompletionMode',
        emailVerificationCompletionModes,
        currentCompletionMode
      )
    }
  }
  if (registrationFieldsApplicable) {
    const registrationFields = await ask(
      `Additional profile fields for registration, invitations, email changes or social sign-in as JSON array (current: ${JSON.stringify(choices.policy.registrationFields)})`
    )
    if (registrationFields) {
      let parsed: unknown
      try {
        parsed = JSON.parse(registrationFields)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        throw new InvalidArgumentsException('policy.registrationFields: enter a valid JSON array')
      }
      choices.policy.registrationFields = parseRegistrationFields(parsed)
    }
  } else {
    choices.policy.registrationFields = []
  }
  if (choices.authentication)
    choices.policy.accessRestrictionHook = await promptForConfirmation(
      `Application restricted-account policy callback provided? (yes/no; current: ${choices.policy.accessRestrictionHook ? 'yes' : 'no'})`,
      choices.policy.accessRestrictionHook
    )
  if (choices.features.includes('invitations'))
    choices.policy.invitationPermissionHook = await promptForConfirmation(
      `Application invitation permission callbacks provided? (yes/no; current: ${choices.policy.invitationPermissionHook ? 'yes' : 'no'})`,
      choices.policy.invitationPermissionHook
    )
  choices.social = await collectSocialChoices(social, choices, saved, ask, log)
  if (
    routes.kind === 'managed' &&
    routes.exclusions === 'saved' &&
    (!choices.managed.length || !choices.authentication)
  )
    choices.managedExcept = []
  if (
    routes.kind === 'managed' &&
    routes.exclusions === 'saved' &&
    /^\/(?:[\w-]+(?:\/[\w-]+)*)?$/.test(choices.routePrefix) &&
    choices.routePrefix !== '/'
  ) {
    const availableRoutes = new Set(
      planSelectedManagedRoutes({ ...choices, managedExcept: [] }).map(({ name }) => name)
    )
    choices.managedExcept = (choices.managedExcept ?? []).filter((name) =>
      availableRoutes.has(name)
    )
  }
  return requireSetupChoices(choices)
}
