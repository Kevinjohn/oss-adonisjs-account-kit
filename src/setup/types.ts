import type { ExistingRoute, ManagedEndpointName } from '../http/routes.ts'
import type { SocialProviderName } from '../types.ts'
import { emailVerificationCompletionModes } from '../config_email_verification.ts'

export { emailVerificationCompletionModes }

export const featureNames = [
  'registration',
  'authentication',
  'emailVerification',
  'passwordReset',
  'emailPasswordManagement',
  'invitations',
  'socialAuthentication',
  'magicLinkLogin',
  'sessionManagement',
  'dataExport',
  'accountDeletion',
] as const

export type SetupFeature = (typeof featureNames)[number]
export const setupModes = ['services', 'managed'] as const
export const guardStrategies = ['session', 'access_tokens'] as const
export const registrationAvailabilities = ['open', 'closed', 'application'] as const
export const userIdTypes = ['integer', 'string', 'uuid'] as const
export const userAdapters = ['lucid', 'custom'] as const
export const mailIntegrations = ['adonisjs-mail', 'custom'] as const
export const mailDeliveries = ['best-effort', 'durable'] as const
export const unverifiedActionNames = ['logout', 'verificationResend', 'passwordReset'] as const

export type GuardStrategy = (typeof guardStrategies)[number]

type SetupAuthentication = {
  guard: string
  applicationRouteRevocation: boolean
} & (
  | {
      readonly strategy: 'session'
      readonly session: {
        secureCookie: boolean
        csrf: boolean
        originChecked: boolean
        persistentStore: boolean
      }
      readonly token?: never
    }
  | {
      readonly strategy: 'access_tokens'
      readonly token: { revocation: boolean; lifetime: string; abilities: string[] }
      readonly session?: never
    }
)

/** Values here are application choices. Deployment values remain environment references. */
export interface SetupChoices {
  version: 1
  mode: (typeof setupModes)[number]
  features: SetupFeature[]
  managed: SetupFeature[]
  managedExcept?: ManagedEndpointName[]
  routePrefix: string
  user: {
    model: string
    table: string
    idType: (typeof userIdTypes)[number]
    adapter: (typeof userAdapters)[number]
  }
  authentication: SetupAuthentication | null
  mail: {
    integration: (typeof mailIntegrations)[number]
    delivery: (typeof mailDeliveries)[number]
    senderEnv: string | null
    transportEnv: string | null
    appName: string
    backendOriginEnv: string
    frontendOriginEnv: string
    destinations: Partial<
      Record<
        'emailVerification' | 'passwordReset' | 'invitation' | 'emailChange' | 'magicLink',
        string
      >
    >
    durableWorkerVerified: boolean
  }
  policy: {
    registration: (typeof registrationAvailabilities)[number]
    registrationFields: Array<{
      name: string
      type: 'string' | 'number' | 'boolean'
      required: boolean
      maxLength?: number
    }>
    password: {
      minLength: number
      maxLength: number | null
      letters: boolean
      mixedCase: boolean
      numbers: boolean
      symbols: boolean
      minScore: number
      rejectCommon?: boolean
      rejectAccountEmail?: boolean
    }
    verificationRequired: boolean
    /**
     * @deprecated Retained in version 1 setup files for compatibility with Account Kit 0.16.0;
     * setup always writes all three actions and no longer prompts for or enforces a subset here.
     */
    unverifiedActions: Array<(typeof unverifiedActionNames)[number]>
    emailVerificationCompletionMode?: (typeof emailVerificationCompletionModes)[number]
    invitationPermissionHook: boolean
    accessRestrictionHook: boolean
  }
  social:
    | { status: 'not-applicable'; reason: string }
    | {
        status: 'enabled'
        providers: SocialProviderName[]
        callbackOriginEnv: string
        /** Absolute path with a {provider} placeholder; token clients own this destination. */
        callbackPath: string
        credentials: Partial<
          Record<SocialProviderName, { clientIdEnv: string; clientSecretEnv: string }>
        >
      }
}

export type SetupInspectionError =
  | { kind: 'invalid-typescript'; message: string }
  | { kind: 'invalid-json'; message: string }
  | { kind: 'invalid-choices'; message: string }

export interface SetupInspection {
  root: string
  existingInstallation: boolean
  files: Record<string, string>
  inspectionErrors?: Record<string, SetupInspectionError>
  guards: string[]
  guardStrategies: Record<string, GuardStrategy>
  guardModels: Record<string, string>
  guardTokenProviders: Record<string, string>
  /** Guards whose user provider is imported from another module, so its model is not read. */
  guardImportedProviders: string[]
  installedVersions: Record<string, string>
  database: 'sqlite' | 'postgres' | 'mysql' | 'unsupported' | 'unknown'
  installedPackages: string[]
  migrationNames: string[]
  migrationDirectory?: string
  migrationDirectoryError?: string
  /** The diagnostic field for `migrationDirectoryError`: a directory or `config/database.ts`. */
  migrationDirectoryErrorField?: string
  existingPrefix: string | null
  routeDefinitions: ExistingRoute[]
  existingChoices: SetupChoices | null
  /** Target choices of an interrupted apply, from `config/account_kit_setup.pending.json`. */
  pendingChoices?: SetupChoices | null
}

export interface SetupDiagnostic {
  field: string
  message: string
  severity: 'error' | 'action'
}

export interface SetupFileChange {
  path: string
  action: 'create' | 'update' | 'unchanged' | 'conflict'
  content: string
  expected?: string
  reason: string
  /** For a planned Account Kit migration: its migration directory and name. */
  migration?: { directory: string; name: string }
}

export interface SetupPlan {
  choices: SetupChoices
  preview: boolean
  changes: SetupFileChange[]
  diagnostics: SetupDiagnostic[]
  differences: string[]
  retirementImpact: {
    inspectedAccounts: number
    affectedAccounts: number
    checkedAt: string
    /** Booted login methods observed by the inventory, independent of persisted setup choices. */
    currentProviders?: SocialProviderName[]
    currentPasswordLogin?: boolean
    currentMagicLinkLogin?: boolean
  } | null
  prerequisites: string[]
  endpoints: string[]
  endpointLocations: Array<{ name: string; method: string; path: string }>
  migrationState:
    'not-generated' | 'generated-application-unknown' | 'partially-generated' | 'unknown'
  readiness: {
    configurationGenerated: boolean
    configurationValid: boolean
    migrationsApplied: false
    externalConfigured: boolean
    workflowVerified: false
    productionReady: false
    delivery: 'best effort' | 'durable' | 'not applicable'
  }
  pillars: Record<'features' | 'user' | 'authentication' | 'mail' | 'social' | 'policy', string>
}
