import type { SetupInspection } from './types.ts'
import {
  matchDirectObject,
  getDirectProperty,
  getImportedBindingName,
  parseSetupSource,
  inspectTopLevelConfig,
  type SetupSource,
} from './ts_source.ts'
import type * as TypeScript from 'typescript'

/**
 * The entries of an object literal whose entries are all `name: value` (identifier or string key)
 * or shorthand `name`, with each shorthand's identifier as its value. Null for any other entry or
 * a repeated name. Unlike `matchDirectObject`, it accepts shorthand, as `config/auth.ts` may.
 */
function getObjectEntries(
  source: SetupSource,
  node: TypeScript.Node
): Map<string, TypeScript.Expression> | null {
  const { ts } = source
  if (!ts.isObjectLiteralExpression(node)) return null
  const entries = new Map<string, TypeScript.Expression>()
  for (const property of node.properties) {
    let name: string
    let value: TypeScript.Expression
    if (
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    ) {
      name = property.name.text
      value = property.initializer
    } else if (
      ts.isShorthandPropertyAssignment(property) &&
      !property.objectAssignmentInitializer
    ) {
      name = property.name.text
      value = property.name
    } else return null
    if (entries.has(name)) return null
    entries.set(name, value)
  }
  return entries
}

function matchDirectCall(
  source: SetupSource,
  node: TypeScript.Node,
  name: string | null
): TypeScript.CallExpression | null {
  const { ts } = source
  return name &&
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === name &&
    node.arguments.length === 1
    ? node
    : null
}

function extractDirectModelPath(
  source: SetupSource,
  provider: TypeScript.ObjectLiteralExpression
): string | null {
  const { ts } = source
  const model = getDirectProperty(source, provider, 'model')?.initializer
  if (
    !model ||
    !ts.isArrowFunction(model) ||
    model.parameters.length ||
    !ts.isCallExpression(model.body) ||
    model.body.expression.kind !== ts.SyntaxKind.ImportKeyword ||
    model.body.arguments.length !== 1 ||
    !ts.isStringLiteral(model.body.arguments[0])
  )
    return null
  return model.body.arguments[0].text
}

/** The initializer of the top-level `const` that `node` names, or `node` itself. */
function resolveLocalConst(
  source: SetupSource,
  node: TypeScript.Expression
): TypeScript.Expression {
  const { ts } = source
  if (!ts.isIdentifier(node)) return node
  const matches = source.file.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) =>
      statement.declarationList.declarations.map((declaration) => ({ statement, declaration }))
    )
    .filter(
      ({ declaration }) => ts.isIdentifier(declaration.name) && declaration.name.text === node.text
    )
  if (matches.length !== 1) return node
  const [{ statement, declaration }] = matches
  return statement.declarationList.flags & ts.NodeFlags.Const && declaration.initializer
    ? declaration.initializer
    : node
}

/** Whether `node` is a runtime binding imported from another module. */
function isImportedBinding(source: SetupSource, node: TypeScript.Expression): boolean {
  const { ts } = source
  if (!ts.isIdentifier(node)) return false
  return source.file.statements.filter(ts.isImportDeclaration).some(({ importClause }) => {
    if (!importClause || importClause.isTypeOnly) return false
    if (importClause.name?.text === node.text) return true
    const named = importClause.namedBindings
    return Boolean(
      named &&
      ts.isNamedImports(named) &&
      named.elements.some((element) => !element.isTypeOnly && element.name.text === node.text)
    )
  })
}

/**
 * Guard strategies, models and token providers from `config/auth.ts`. A guard or provider may be
 * a top-level `const` in the same file, named directly or by shorthand. A provider imported from another module is listed in
 * `importedProviders`, because its model cannot be read from this file.
 */
export async function inspectGuards(sourceText: string): Promise<{
  strategies: SetupInspection['guardStrategies']
  models: SetupInspection['guardModels']
  tokenProviders: SetupInspection['guardTokenProviders']
  importedProviders: SetupInspection['guardImportedProviders']
}> {
  const strategies: SetupInspection['guardStrategies'] = {}
  const models: SetupInspection['guardModels'] = {}
  const tokenProviders: SetupInspection['guardTokenProviders'] = {}
  const importedProviders: SetupInspection['guardImportedProviders'] = []
  if (!sourceText) return { strategies, models, tokenProviders, importedProviders }
  const source = await parseSetupSource(sourceText)
  const configName = getImportedBindingName(source, '@adonisjs/auth', 'defineConfig')
  const config = configName && inspectTopLevelConfig(source, configName)?.object
  const guardsNode = config && getDirectProperty(source, config, 'guards')?.initializer
  const guards = guardsNode && getObjectEntries(source, guardsNode)
  if (!guards) return { strategies, models, tokenProviders, importedProviders }
  const sessionProvider = getImportedBindingName(
    source,
    '@adonisjs/auth/session',
    'sessionUserProvider'
  )
  const bindings = [
    {
      kind: 'session' as const,
      guard: getImportedBindingName(source, '@adonisjs/auth/session', 'sessionGuard'),
      provider: sessionProvider,
    },
    {
      kind: 'session' as const,
      guard: getImportedBindingName(
        source,
        '@kevinjohn/adonisjs-account-kit/auth',
        'accountKitSessionGuard'
      ),
      provider: sessionProvider,
    },
    {
      kind: 'access_tokens' as const,
      guard: getImportedBindingName(source, '@adonisjs/auth/access_tokens', 'tokensGuard'),
      provider: getImportedBindingName(
        source,
        '@adonisjs/auth/access_tokens',
        'tokensUserProvider'
      ),
    },
  ]
  for (const [name, value] of guards) {
    const initializer = resolveLocalConst(source, value)
    const binding = bindings.find(({ guard }) => matchDirectCall(source, initializer, guard))
    if (!binding) continue
    strategies[name] = binding.kind
    const guardCall = matchDirectCall(source, initializer, binding.guard)!
    const providerOption = getObjectEntries(source, guardCall.arguments[0])?.get('provider')
    const provider = providerOption && resolveLocalConst(source, providerOption)
    if (provider && isImportedBinding(source, provider)) {
      importedProviders.push(name)
      continue
    }
    const providerCall = provider && matchDirectCall(source, provider, binding.provider)
    const providerOptions = providerCall && matchDirectObject(source, providerCall.arguments[0])
    const model = providerOptions && extractDirectModelPath(source, providerOptions)
    if (model) models[name] = model
    if (binding.kind === 'access_tokens' && providerOptions) {
      const tokens = getDirectProperty(source, providerOptions, 'tokens')?.initializer
      if (tokens && source.ts.isStringLiteral(tokens)) tokenProviders[name] = tokens.text
    }
  }
  return { strategies, models, tokenProviders, importedProviders }
}
