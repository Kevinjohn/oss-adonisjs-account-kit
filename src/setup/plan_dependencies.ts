// Setup planning phase: selected package presence and version range diagnostics.
import type { SetupChoices, SetupInspection, SetupDiagnostic } from './types.ts'
import { hasEmailFlow, addSetupDiagnostic } from './shared.ts'

type SupportedRange = {
  range: string
  /** Without a readable installed version the package is skipped unless this says otherwise. */
  unknownVersion?: 'report' | 'reportIfInstalled'
  supports: (version: string) => boolean
  message: (version: string | undefined) => string
}

function createSupportedCaretRange(
  name: string,
  minimum: readonly [number, number, number]
): SupportedRange {
  const range = `^${minimum.join('.')}`
  return {
    range,
    supports: (version) => {
      const parts = version
        .match(/^(\d+)\.(\d+)\.(\d+)(?:\+[^\s]+)?$/)
        ?.slice(1)
        .map(Number)
      return Boolean(
        parts &&
        parts[0] === minimum[0] &&
        (parts[1] > minimum[1] || (parts[1] === minimum[1] && parts[2] >= minimum[2]))
      )
    },
    message: (version) => `Installed ${name}@${version} is outside supported ${range} range`,
  }
}

export const supportedDependencyRanges: Record<string, SupportedRange> = {
  'typescript': {
    range: '^5.9.3 || ^6.0.3',
    unknownVersion: 'report',
    supports: (version) => {
      const parts = version
        .match(/^(\d+)\.(\d+)\.(\d+)$/)
        ?.slice(1)
        .map(Number)
      return Boolean(
        parts &&
        ((parts[0] === 5 && (parts[1] > 9 || (parts[1] === 9 && parts[2] >= 3))) ||
          (parts[0] === 6 && (parts[1] > 0 || parts[2] >= 3)))
      )
    },
    message: (version) =>
      `Installed TypeScript version ${version ?? 'unknown'} is outside supported ^5.9.3 || ^6.0.3 range`,
  },
  '@adonisjs/core': createSupportedCaretRange('@adonisjs/core', [7, 0, 0]),
  '@adonisjs/lucid': createSupportedCaretRange('@adonisjs/lucid', [22, 4, 2]),
  '@adonisjs/limiter': createSupportedCaretRange('@adonisjs/limiter', [3, 0, 0]),
  '@adonisjs/auth': createSupportedCaretRange('@adonisjs/auth', [10, 0, 0]),
  '@adonisjs/session': createSupportedCaretRange('@adonisjs/session', [8, 1, 0]),
  '@adonisjs/shield': createSupportedCaretRange('@adonisjs/shield', [9, 0, 0]),
  '@vinejs/vine': createSupportedCaretRange('@vinejs/vine', [4, 4, 0]),
  '@adonisjs/mail': createSupportedCaretRange('@adonisjs/mail', [10, 0, 0]),
  '@adonisjs/ally': {
    range: '>=6.3.2 <6.4.0',
    unknownVersion: 'reportIfInstalled',
    supports: (version) => {
      const patch = version.match(/^6\.3\.(\d+)$/)?.[1]
      return patch !== undefined && Number(patch) >= 2
    },
    message: (version) =>
      `Installed @adonisjs/ally@${version || 'unknown'} is outside the verified range >=6.3.2 <6.4.0`,
  },
}

export async function planDependencies(
  choices: SetupChoices,
  state: SetupInspection,
  diagnostics: SetupDiagnostic[]
): Promise<string[]> {
  const selectedPackages = [
    'typescript',
    '@adonisjs/core',
    '@adonisjs/lucid',
    '@adonisjs/limiter',
    '@kevinjohn/adonisjs-account-kit',
    ...(choices.managed.length ? ['@adonisjs/auth', '@vinejs/vine'] : []),
    ...(choices.authentication?.strategy === 'session' && choices.managed.length
      ? ['@adonisjs/session', '@adonisjs/shield']
      : []),
    ...(hasEmailFlow(choices) && choices.mail.integration === 'adonisjs-mail'
      ? ['@adonisjs/mail']
      : []),
    ...(choices.social.status === 'enabled' ? ['@adonisjs/ally'] : []),
  ]
  const missingPackages = selectedPackages.filter((name) => !state.installedPackages.includes(name))
  for (const name of missingPackages)
    addSetupDiagnostic(
      diagnostics,
      `dependencies.${name}`,
      `Install ${name} explicitly before applying`
    )
  for (const name of selectedPackages) {
    const range = supportedDependencyRanges[name]
    if (!range || missingPackages.includes(name)) continue
    const version = state.installedVersions[name]
    const reportUnknown =
      range.unknownVersion === 'report' ||
      (range.unknownVersion === 'reportIfInstalled' && state.installedPackages.includes(name))
    if (version ? range.supports(version) : !reportUnknown) continue
    addSetupDiagnostic(diagnostics, `dependencies.${name}`, range.message(version))
  }
  return missingPackages
}
