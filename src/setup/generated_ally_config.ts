import { RuntimeException } from '@adonisjs/core/exceptions'
import type { SetupChoices } from './types.ts'
import { requiredEnvHelperLines } from './generated_env_helpers.ts'

export function generateAllyConfigSource(choices: SetupChoices): string {
  if (choices.social.status !== 'enabled')
    throw new RuntimeException('Social providers are not selected')
  const social = choices.social
  const origin = social.callbackOriginEnv
  return [
    "import { defineConfig, services } from '@adonisjs/ally'",
    "import type { InferSocialProviders } from '@adonisjs/ally/types'",
    "import { InvalidArgumentsException } from '@adonisjs/core/exceptions'",
    '',
    ...requiredEnvHelperLines,
    '',
    'const allyConfig = defineConfig({',
    ...social.providers.map((provider) => {
      const refs = social.credentials[provider]!
      const path = social.callbackPath.replace('{provider}', provider)
      return [
        `  ${provider}: services.${provider}({`,
        `    clientId: requiredEnv(${JSON.stringify(refs.clientIdEnv)}),`,
        `    clientSecret: requiredEnv(${JSON.stringify(refs.clientSecretEnv)}),`,
        `    callbackUrl: new URL(${JSON.stringify(path)}, requiredEnv(${JSON.stringify(origin)})).toString(),`,
        ...(provider === 'github' ? ["    scopes: ['user:email'],"] : []),
        '  }),',
      ].join('\n')
    }),
    '})',
    '',
    "declare module '@adonisjs/ally/types' {",
    '  interface SocialProviders extends InferSocialProviders<typeof allyConfig> {}',
    '}',
    '',
    'export default allyConfig',
    '',
  ].join('\n')
}

export const retiredAllyConfigSource = [
  '// Account Kit setup retired its Ally providers.',
  "import { defineConfig } from '@adonisjs/ally'",
  '',
  'export default defineConfig({})',
  '',
].join('\n')
