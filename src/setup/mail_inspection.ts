import { E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE } from '../errors.ts'
import {
  getDefaultImportName,
  inspectDefaultExportExpression,
  getDirectProperty,
  hasAmbiguousRuntimeModuleImports,
  hasUnsafeBindingReferences,
  hasUnsafeObjectEntries,
  getImportedBindingName,
  parseSetupSource,
  hasSafeEnvironmentGetter,
  unwrapStaticExpression,
} from './ts_source.ts'
import {
  resolveEnvironmentNameFromGetter,
  resolveSelectedEnvironmentValue,
} from './selected_environment.ts'
import { nativeMailTransports } from './shared.ts'

export async function classifyMailerSelection(
  text: string,
  root: string,
  transportEnv: string | null,
  env?: NodeJS.ProcessEnv
): Promise<'missing' | 'invalid' | 'unsafe' | 'unresolved' | 'present'> {
  let source
  try {
    source = await parseSetupSource(text)
  } catch {
    return 'unsafe'
  }
  const { ts } = source
  if (
    hasAmbiguousRuntimeModuleImports(source, '@adonisjs/mail') ||
    hasAmbiguousRuntimeModuleImports(source, '#start/env')
  )
    return 'unsafe'
  const envBinding =
    getDefaultImportName(source, '#start/env') ??
    getImportedBindingName(source, '#start/env', 'default')
  if (envBinding && !hasSafeEnvironmentGetter(source, envBinding)) return 'unsafe'
  const exported = inspectDefaultExportExpression(source)?.expression
  if (!exported) return 'unsafe'
  const target = unwrapStaticExpression(source, exported)
  const factory = getImportedBindingName(source, '@adonisjs/mail', 'defineConfig')
  if (
    factory &&
    hasUnsafeBindingReferences(
      source,
      factory,
      (call) =>
        ts.isIdentifier(call.expression) && call.expression.text === factory && call === target
    )
  )
    return 'unsafe'
  const object =
    target && ts.isObjectLiteralExpression(target)
      ? target
      : factory &&
          target &&
          ts.isCallExpression(target) &&
          ts.isIdentifier(target.expression) &&
          target.expression.text === factory &&
          target.arguments.length === 1 &&
          ts.isObjectLiteralExpression(target.arguments[0])
        ? target.arguments[0]
        : null
  if (!object || hasUnsafeObjectEntries(source, object)) return 'unsafe'
  const mailersValue = getDirectProperty(source, object, 'mailers')?.initializer
  const mailers = mailersValue && unwrapStaticExpression(source, mailersValue)
  if (!mailers || !ts.isObjectLiteralExpression(mailers) || hasUnsafeObjectEntries(source, mailers))
    return 'unsafe'
  if (mailers.properties.length === 0) return 'missing'
  const selectorValue = getDirectProperty(source, object, 'default')?.initializer
  const selector = selectorValue && unwrapStaticExpression(source, selectorValue)
  let selected: string
  if (selector && ts.isStringLiteral(selector)) selected = selector.text
  else if (selector && transportEnv) {
    try {
      const resolved = await resolveEnvironmentNameFromGetter(
        source,
        root,
        envBinding,
        selector,
        transportEnv,
        env
      )
      if (resolved === undefined) return 'unsafe'
      if (resolved === null) return 'unresolved'
      selected = resolved
    } catch (error) {
      if (error instanceof E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE) return 'unresolved'
      // A blank selector is unset at runtime, not an unsafe module; duplicates stay blocking.
      const value = await resolveSelectedEnvironmentValue(root, transportEnv, env).catch(() => null)
      return value?.trim() === '' ? 'unresolved' : 'unsafe'
    }
  } else return 'unsafe'
  if (!selected) return 'unsafe'
  const mailer = getDirectProperty(source, mailers, selected)
  if (!mailer) return 'missing'
  const value = unwrapStaticExpression(source, mailer.initializer)
  if (
    value.kind === ts.SyntaxKind.NullKeyword ||
    ts.isVoidExpression(value) ||
    (ts.isIdentifier(value) && value.text === 'undefined') ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    ts.isNumericLiteral(value) ||
    ts.isBigIntLiteral(value) ||
    ts.isStringLiteral(value) ||
    ts.isNoSubstitutionTemplateLiteral(value) ||
    ts.isTemplateExpression(value) ||
    ts.isArrayLiteralExpression(value) ||
    ts.isObjectLiteralExpression(value) ||
    ts.isRegularExpressionLiteral(value) ||
    ts.isPrefixUnaryExpression(value)
  )
    return 'invalid'
  const transports = getImportedBindingName(source, '@adonisjs/mail', 'transports')
  if (
    transports &&
    hasUnsafeBindingReferences(
      source,
      transports,
      (call) =>
        ts.isPropertyAccessExpression(call.expression) &&
        nativeMailTransports.has(call.expression.name.text)
    )
  )
    return 'unsafe'
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return 'present'
  if (
    transports &&
    ts.isCallExpression(value) &&
    ts.isPropertyAccessExpression(value.expression) &&
    ts.isIdentifier(value.expression.expression) &&
    value.expression.expression.text === transports &&
    nativeMailTransports.has(value.expression.name.text)
  )
    return 'present'
  if (
    ts.isCallExpression(value) &&
    (ts.isIdentifier(value.expression) || ts.isPropertyAccessExpression(value.expression)) &&
    !(
      ts.isPropertyAccessExpression(value.expression) &&
      ts.isIdentifier(value.expression.expression) &&
      [envBinding, transports].includes(value.expression.expression.text)
    )
  )
    return 'unresolved'
  return 'unsafe'
}
