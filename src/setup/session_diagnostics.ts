import { envName } from './diagnostics.ts'
import { resolveSelectedEnvironment } from './selected_environment_values.ts'
import {
  getDefaultImportName,
  getDirectProperty,
  isExactCall,
  getExportedObject,
  getImportedBindingName,
  parseSetupSource,
  hasSafeEnvironmentGetter,
  type SetupSource,
} from './ts_source.ts'
import type * as TypeScript from 'typescript'

/**
 * The variable name in `env.get('NAME', ...)`, whatever the remaining arguments are, and the
 * fallback when it is a string literal.
 */
function extractEnvironmentVariableName(
  source: SetupSource,
  expression: TypeScript.Expression
): { variable: string; fallback: string | null } | null {
  const envBinding = getDefaultImportName(source, '#start/env')
  if (
    !envBinding ||
    !isExactCall(source, expression, envBinding, 'get') ||
    !hasSafeEnvironmentGetter(source, envBinding) ||
    expression.arguments.length < 1 ||
    !source.ts.isStringLiteral(expression.arguments[0])
  )
    return null
  const variable = expression.arguments[0].text
  const fallback = expression.arguments[1]
  return envName.test(variable) && variable.trim() === variable
    ? { variable, fallback: fallback && source.ts.isStringLiteral(fallback) ? fallback.text : null }
    : null
}

/** A diagnostic-only classifier; it never authorizes automatic attestation. */
export async function inspectSelectedSessionStore(
  input: string | SetupSource,
  root: string,
  env?: NodeJS.ProcessEnv
): Promise<{
  name: string | null
  kind: string | null
  configured: boolean
} | null> {
  const source = typeof input === 'string' ? await parseSetupSource(input) : input
  const object = getExportedObject(
    source,
    getImportedBindingName(source, '@adonisjs/session', 'defineConfig') ?? undefined
  )
  const store = object && getDirectProperty(source, object, 'store')
  const stores = object && getDirectProperty(source, object, 'stores')
  if (!store || !stores || !source.ts.isObjectLiteralExpression(stores.initializer)) return null
  let name: string | null = null
  if (source.ts.isStringLiteral(store.initializer)) name = store.initializer.text
  else {
    const selector = extractEnvironmentVariableName(source, store.initializer)
    if (selector)
      name = (await resolveSelectedEnvironment(root, selector.variable, env)) ?? selector.fallback
  }
  if (!name) return { name: null, kind: null, configured: false }
  const storesName = getImportedBindingName(source, '@adonisjs/session', 'stores') ?? 'stores'
  const selected = getDirectProperty(source, stores.initializer, name)
  const initializer = selected?.initializer
  const kind =
    initializer &&
    source.ts.isCallExpression(initializer) &&
    source.ts.isPropertyAccessExpression(initializer.expression) &&
    source.ts.isIdentifier(initializer.expression.expression) &&
    initializer.expression.expression.text === storesName
      ? initializer.expression.name.text
      : null
  return { name, kind, configured: selected !== undefined && selected !== null }
}
