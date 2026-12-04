import type * as TypeScript from 'typescript'
import { extractLazyImportPath, parseSetupSource, walk } from './ts_source.ts'

const defineCommandsModule = '@kevinjohn/adonisjs-account-kit/define_commands'

/** Local names bound to the package's `defineCommands` by a value import, aliases included. */
function defineCommandsNames(ts: typeof TypeScript, file: TypeScript.SourceFile): Set<string> {
  const names = new Set<string>()
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== defineCommandsModule ||
      statement.importClause?.isTypeOnly
    )
      continue
    const named = statement.importClause?.namedBindings
    if (!named || !ts.isNamedImports(named)) continue
    for (const element of named.elements) {
      if (!element.isTypeOnly && (element.propertyName ?? element.name).text === 'defineCommands')
        names.add(element.name.text)
    }
  }
  return names
}

/**
 * Check defineConfig({ commands: [...] }) for a static lazy import of `commandPath` or a call to
 * the package's `defineCommands`, which loads the same commands less any it excludes.
 */
export async function hasRegisteredCommand(
  sourceText: string,
  commandPath: string
): Promise<boolean> {
  const source = await parseSetupSource(sourceText)
  const { ts, file } = source
  let config: TypeScript.ObjectLiteralExpression | undefined
  walk(source, (node) => {
    if (config || !ts.isCallExpression(node) || node.expression.getText(file) !== 'defineConfig') {
      return
    }
    const argument = node.arguments[0]
    if (argument && ts.isObjectLiteralExpression(argument)) config = argument
  })
  if (!config) return false

  const commandsProperty = config.properties.find(
    (property) =>
      ts.isPropertyAssignment(property) &&
      !ts.isComputedPropertyName(property.name) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === 'commands'
  )
  if (!commandsProperty || !ts.isPropertyAssignment(commandsProperty)) return false
  const commands = commandsProperty.initializer
  if (!ts.isArrayLiteralExpression(commands)) return false
  const loaders = defineCommandsNames(ts, file)
  return commands.elements.some(
    (entry) =>
      extractLazyImportPath(source, entry) === commandPath ||
      (ts.isCallExpression(entry) &&
        ts.isIdentifier(entry.expression) &&
        loaders.has(entry.expression.text))
  )
}
