import {
  inspectDefaultExportExpression,
  getDirectProperty,
  getImportedBindingName,
  parseSetupSource,
  unwrapStaticExpression,
  type SetupSource,
} from './ts_source.ts'

export const requiredShieldCsrfMethods = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

export type ShieldCsrfInspection = {
  enabled: 'true' | 'false' | 'dynamic' | 'missing'
  exceptRoutes: 'none' | 'configured' | 'dynamic'
  methods:
    { kind: 'covered' } | { kind: 'missing-methods'; missing: string[] } | { kind: 'dynamic' }
}

const missingShieldCsrf: ShieldCsrfInspection = {
  enabled: 'missing',
  exceptRoutes: 'none',
  methods: { kind: 'covered' },
}

export async function inspectShieldCsrfSetting(text: string): Promise<ShieldCsrfInspection> {
  let source: SetupSource
  try {
    source = await parseSetupSource(text)
  } catch {
    return missingShieldCsrf
  }
  const { ts } = source
  const shieldFactory = getImportedBindingName(source, '@adonisjs/shield', 'defineConfig')
  const target = inspectDefaultExportExpression(source)
  const expression = target?.expression
  const object =
    expression && ts.isObjectLiteralExpression(expression)
      ? expression
      : shieldFactory &&
          expression &&
          ts.isCallExpression(expression) &&
          ts.isIdentifier(expression.expression) &&
          expression.expression.text === shieldFactory &&
          expression.arguments.length === 1 &&
          ts.isObjectLiteralExpression(expression.arguments[0])
        ? expression.arguments[0]
        : null
  const csrf = object && getDirectProperty(source, object, 'csrf')
  if (!csrf || !ts.isObjectLiteralExpression(csrf.initializer)) return missingShieldCsrf
  const enabledProp = getDirectProperty(source, csrf.initializer, 'enabled')
  if (!enabledProp) return missingShieldCsrf
  const enabledValue = unwrapStaticExpression(source, enabledProp.initializer)
  const enabled =
    enabledValue.kind === ts.SyntaxKind.TrueKeyword
      ? 'true'
      : enabledValue.kind === ts.SyntaxKind.FalseKeyword
        ? 'false'
        : 'dynamic'

  const exceptRoutesProp = getDirectProperty(source, csrf.initializer, 'exceptRoutes')
  let exceptRoutes: ShieldCsrfInspection['exceptRoutes'] = 'none'
  if (exceptRoutesProp) {
    const value = unwrapStaticExpression(source, exceptRoutesProp.initializer)
    if (ts.isArrayLiteralExpression(value)) {
      if (value.elements.length === 0) exceptRoutes = 'none'
      else if (
        value.elements.every((element) => {
          const unwrapped = unwrapStaticExpression(source, element)
          return ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)
        })
      )
        exceptRoutes = 'configured'
      else exceptRoutes = 'dynamic'
    } else {
      exceptRoutes = 'dynamic'
    }
  }

  const methodsProp = getDirectProperty(source, csrf.initializer, 'methods')
  let methods: ShieldCsrfInspection['methods'] = { kind: 'covered' }
  if (methodsProp) {
    const value = unwrapStaticExpression(source, methodsProp.initializer)
    if (ts.isArrayLiteralExpression(value)) {
      const configured = new Set<string>()
      let allStatic = true
      for (const element of value.elements) {
        const unwrapped = unwrapStaticExpression(source, element)
        if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped))
          configured.add(unwrapped.text.toUpperCase())
        else {
          allStatic = false
          break
        }
      }
      if (!allStatic) {
        methods = { kind: 'dynamic' }
      } else {
        const missing = requiredShieldCsrfMethods.filter((method) => !configured.has(method))
        methods = missing.length ? { kind: 'missing-methods', missing } : { kind: 'covered' }
      }
    } else {
      methods = { kind: 'dynamic' }
    }
  }

  return { enabled, exceptRoutes, methods }
}

export async function classifyShieldCsrfSetting(
  text: string
): Promise<'true' | 'false' | 'dynamic' | 'missing'> {
  const inspection = await inspectShieldCsrfSetting(text)
  return inspection.enabled
}
