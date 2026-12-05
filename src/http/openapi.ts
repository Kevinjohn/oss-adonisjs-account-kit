/** Builds an OpenAPI 3.1 document for exactly the managed routes registered on one router. */
import { managedEndpointSchemas, ref } from './openapi_schemas.ts'
import { buildSharedSchemas } from './openapi_components.ts'
import {
  buildRequestBodySchema as buildBodySchema,
  closed,
  proofToken,
  string,
} from './openapi_primitives.ts'
import type {
  JsonSchema,
  ManagedOpenApiInput,
  ManagedOpenApiOptions,
  ManagedRouteRegistration,
  OpenApiDocument,
  ReplaceableRequestEndpoint,
} from './openapi_types.ts'
import type { ManagedCapability, ManagedRoute } from './route_types.ts'
import { answersCommittedFailure } from './routes.ts'
import type { EmailVerificationCompletionMode } from '../types_configuration.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'

export type { ManagedOpenApiInput, OpenApiDocument } from './openapi_types.ts'

const tagDescriptions: Record<ManagedCapability, string> = {
  authentication: 'Sign-in, sign-out and the current account.',
  registration: 'Public registration.',
  passwordReset: 'Password reset by email link.',
  emailVerification: 'Email verification links.',
  emailPasswordManagement: 'Profile, email change and password change.',
  invitations: 'Invitations sent by signed-in users.',
  socialAuthentication: 'Social sign-in, linking and identities.',
  magicLinkLogin: 'Sign-in by a one-use email link.',
  sessionManagement: 'Signed-in devices: list and revoke sign-ins.',
  dataExport: 'Account data export.',
  accountDeletion: 'Permanent account deletion.',
}

const replaceable: Record<ReplaceableRequestEndpoint, keyof ManagedRouteRegistration['replaced']> =
  {
    'auth.signup': 'registration',
    'auth.invitation.accept': 'invitationAcceptance',
    'account.profile.update': 'profile',
  }

const proofHeaders = {
  'Cache-Control': { $ref: '#/components/headers/NoStore' },
  'Referrer-Policy': { $ref: '#/components/headers/NoReferrer' },
}

function openApiPath(path: string): string {
  return path.replace(/:([A-Za-z_]\w*)/g, '{$1}')
}

function buildPathParameters(route: ManagedRoute, providers: readonly string[]): JsonSchema[] {
  return [...route.path.matchAll(/:([A-Za-z_]\w*)/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    schema:
      name === 'provider' ? ref('SocialProvider') : { type: 'string', pattern: '^[1-9][0-9]*$' },
    description:
      name === 'id' ? 'Positive integer identifier.' : `One of: ${providers.join(', ')}.`,
  }))
}

function security(route: ManagedRoute, strategy: ManagedRouteRegistration['strategy']) {
  const schemas = managedEndpointSchemas[route.name]
  if (strategy === 'session') {
    if (route.method !== 'GET') return [{ sessionCookie: [], csrfToken: [] }]
    return route.access === 'public' && !schemas.providerCallback ? [] : [{ sessionCookie: [] }]
  }
  if (route.access !== 'public') return [{ bearerToken: [] }]
  return schemas.optionalAuth && !schemas.providerCallback ? [{}, { bearerToken: [] }] : []
}

function buildErrorResponseSchema(
  description: string,
  json: JsonSchema,
  headers: JsonSchema
): JsonSchema {
  return {
    description,
    headers: { Vary: { $ref: '#/components/headers/VaryAccept' }, ...headers },
    content: {
      'application/json': { schema: json },
      'application/vnd.api+json': { schema: ref('JsonApiErrorBody') },
    },
  }
}

function buildErrorResponses(
  route: ManagedRoute,
  hasInput: boolean,
  conflict: boolean,
  setsPassword: boolean
) {
  const headers = route.proof
    ? proofHeaders
    : { 'Cache-Control': { $ref: '#/components/headers/NoStore' } }
  const error = (description: string, json: JsonSchema = ref('ManagedErrorBody')) =>
    buildErrorResponseSchema(description, json, headers)
  const schemas = managedEndpointSchemas[route.name]
  const authenticates =
    route.access !== 'public' || Boolean(schemas.authenticates || schemas.optionalAuth)
  const responses: Record<string, JsonSchema> = {}
  if (route.proof)
    responses[400] = error('The link, proof or social flow state is invalid or expired.')
  if (authenticates) responses[401] = error('Authentication failed.')
  if (authenticates || schemas.forbidden)
    responses[403] = error('Forbidden, or email verification is required.')
  if (route.path.includes(':id') || (route.proof && route.capability === 'socialAuthentication'))
    responses[404] = error('Not found.')
  if (conflict) responses[409] = error('The request conflicts with existing account state.')
  if (hasInput)
    responses[422] = error('The request was rejected.', {
      oneOf: [ref('ManagedErrorBody'), ref('ValidationErrorBody')],
    })
  responses[429] = buildErrorResponseSchema('Too many requests.', ref('ManagedErrorBody'), {
    ...headers,
    'Retry-After': { $ref: '#/components/headers/RetryAfter' },
  })
  responses[500] = error('The operation failed.')
  if (setsPassword)
    responses[503] = error('Required password screening is temporarily unavailable.')
  return responses
}

function buildSuccessResponses(
  route: ManagedRoute,
  strategy: ManagedRouteRegistration['strategy'],
  hidesAccountExistence: boolean
): Record<string, JsonSchema> {
  if (hidesAccountExistence)
    return {
      202: {
        description: 'Signup request accepted without issuing credentials.',
        headers: { 'Cache-Control': proofHeaders['Cache-Control'] },
        content: { 'application/json': { schema: closed({ message: string() }) } },
      },
    }

  const schemas = managedEndpointSchemas[route.name]
  const declared = schemas.success(strategy)
  const headers = route.proof
    ? proofHeaders
    : schemas.noStore
      ? { 'Cache-Control': proofHeaders['Cache-Control'] }
      : undefined
  const responses: Record<string, JsonSchema> = {}
  const committed = answersCommittedFailure(route)
  for (const [status, response] of Object.entries(declared)) {
    const schema =
      committed && status === '202' && response.schema
        ? { oneOf: [response.schema, ref('ManagedCommittedSuccess')] }
        : response.schema
    responses[status] = {
      description: response.description,
      ...(headers ? { headers } : {}),
      ...(schema ? { content: { 'application/json': { schema } } } : {}),
    }
  }
  if (committed && !('202' in responses))
    responses[202] = {
      description:
        'The change committed, but a follow-up (notification or hook) failed. Do not retry.',
      ...(headers ? { headers } : {}),
      content: { 'application/json': { schema: ref('ManagedCommittedSuccess') } },
    }
  return responses
}

function buildRequestBodySchema(
  route: ManagedRoute,
  input: ManagedOpenApiInput,
  requestBodies: ManagedOpenApiOptions['requestBodies']
): JsonSchema | undefined {
  const name = route.name as ReplaceableRequestEndpoint
  const override = requestBodies?.[name]
  if (name in replaceable && input.registration.replaced[replaceable[name]] && !override)
    throw new InvalidArgumentsException(
      `OpenAPI generation needs openapi.requestBodies['${name}'] because the application replaced its validator`
    )
  const schema =
    override ?? managedEndpointSchemas[route.name].requestBody?.(input.registration.strategy)
  return schema && { required: true, content: { 'application/json': { schema } } }
}

/** The completion mode from the resolved config, else the deprecated manual option. */
function resolveCompletionMode(input: ManagedOpenApiInput): EmailVerificationCompletionMode {
  const configured = input.config?.emailVerification.completionMode
  const manual = input.emailVerificationCompletionMode
  if (configured && manual && configured !== manual)
    throw new InvalidArgumentsException(
      `OpenAPI generation got emailVerificationCompletionMode '${manual}', but config.emailVerification.completionMode is '${configured}'`
    )
  return configured ?? manual ?? 'set-password'
}

/**
 * Generate the document. Throws when an application extension has no matching schema.
 *
 * @example
 * ```ts
 * import { configProvider } from '@adonisjs/core'
 * import app from '@adonisjs/core/services/app'
 * import { generateManagedOpenApi } from '@kevinjohn/adonisjs-account-kit/http'
 *
 * const document = generateManagedOpenApi({
 *   registration,
 *   info: { title: 'Example Studio Accounts', version: '1.0.0' },
 *   config: await configProvider.resolve(app, app.config.get('account_kit')),
 * })
 * ```
 */
export function generateManagedOpenApi(input: ManagedOpenApiInput): OpenApiDocument {
  const { registration } = input
  const completionMode = resolveCompletionMode(input)
  const accountSchema = input.accountSchema ?? registration.openapi?.accountSchema
  const requestBodies = { ...registration.openapi?.requestBodies, ...input.requestBodies }
  const paths: OpenApiDocument['paths'] = {}
  const tags = new Set<ManagedCapability>()

  for (const route of registration.routes) {
    const schemas = managedEndpointSchemas[route.name]
    const hidesAccountExistence =
      route.name === 'auth.signup' && registration.signupHidesAccountExistence === true
    const confirmOnlyVerification =
      route.name === 'auth.emailVerification.complete' && completionMode === 'confirm-only'
    const description = hidesAccountExistence
      ? 'Application-mode signup requires an admission callback. Closed registration returns 403. Eligible new and duplicate addresses receive the same response.'
      : confirmOnlyVerification
        ? undefined
        : schemas.description
    const body = confirmOnlyVerification
      ? {
          required: true,
          content: {
            'application/json': { schema: buildBodySchema({ token: proofToken() }, ['token']) },
          },
        }
      : buildRequestBodySchema(route, input, requestBodies)
    const parameters = [
      ...buildPathParameters(route, registration.socialProviders),
      ...(schemas.query ?? []).map((parameter) => ({ in: 'query', ...parameter })),
    ]
    tags.add(route.capability)
    const operation: JsonSchema = {
      operationId: route.name,
      tags: [route.capability],
      summary: hidesAccountExistence
        ? 'Accept a signup request without signing in'
        : confirmOnlyVerification
          ? 'Verify the email address'
          : schemas.summary,
      ...(description ? { description } : {}),
      security: security(route, registration.strategy),
      ...(parameters.length ? { parameters } : {}),
      ...(body ? { requestBody: body } : {}),
      responses: {
        ...buildSuccessResponses(route, registration.strategy, hidesAccountExistence),
        ...buildErrorResponses(
          route,
          Boolean(body || parameters.length),
          Boolean(schemas.conflict),
          Boolean(schemas.setsPassword && !confirmOnlyVerification)
        ),
      },
    }
    const path = openApiPath(route.path)
    paths[path] = { ...paths[path], [route.method.toLowerCase()]: operation }
  }

  // `SocialFlowResult` is a component whose bodies carry `IssuedAccount`.
  const usesAccount = JSON.stringify(paths).match(
    /#\/components\/schemas\/((Issued)?Account|SocialFlowResult)"/
  )
  if (usesAccount && registration.replaced.representAccount && !accountSchema)
    throw new InvalidArgumentsException(
      'OpenAPI generation needs openapi.accountSchema because the application sets representAccount'
    )

  return {
    openapi: '3.1.0',
    info: input.info,
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    tags: [...tags].map((name) => ({ name, description: tagDescriptions[name] })),
    paths,
    components: {
      schemas: {
        ...buildSharedSchemas(),
        Account: accountSchema ?? ref('SafeAccount'),
        IssuedAccount: accountSchema
          ? {
              anyOf: [ref('Account'), ref('SafeAccount')],
              description:
                'The application representation, or the default fields when representation fails after the change committed.',
            }
          : ref('SafeAccount'),
        SocialProvider: registration.socialProviders.length
          ? { enum: [...registration.socialProviders] }
          : { type: 'string' },
      },
      headers: {
        VaryAccept: { schema: { type: 'string' }, description: 'Includes `Accept`.' },
        RetryAfter: {
          schema: { type: 'integer', minimum: 1 },
          description: 'Seconds until the request may be retried.',
        },
        NoStore: { schema: { const: 'no-store' } },
        NoReferrer: { schema: { const: 'no-referrer' } },
      },
      securitySchemes:
        registration.strategy === 'session'
          ? {
              sessionCookie: {
                type: 'apiKey',
                in: 'cookie',
                name: input.sessionCookieName ?? 'adonis-session',
              },
              csrfToken: {
                type: 'apiKey',
                in: 'header',
                name: 'X-CSRF-TOKEN',
                description: 'From `GET auth/csrf`. Required on every unsafe method.',
              },
            }
          : { bearerToken: { type: 'http', scheme: 'bearer' } },
    },
  }
}
