import type { SetupDiagnostic, SetupFileChange } from './types.ts'
import { addSetupDiagnostic } from './shared.ts'
import { parseSetupSource, walk } from './ts_source.ts'

/** Confirm the runtime package alias resolves to the exact contained source we inspect. */
export function hasConventionalSetupImport(
  manifestText: string | undefined,
  specifier: string,
  wildcard: string,
  wildcardTarget: string,
  exactTarget: string
): boolean {
  const manifest = JSON.parse(manifestText ?? '{}') as {
    imports?: Record<string, unknown>
  }
  const imports = manifest.imports ?? {}
  if (imports[specifier] !== undefined) return imports[specifier] === exactTarget
  const overlaps = Object.keys(imports).some((key) => {
    if (key === specifier || key === wildcard) return false
    const star = key.indexOf('*')
    return (
      star >= 0 &&
      specifier.startsWith(key.slice(0, star)) &&
      specifier.endsWith(key.slice(star + 1))
    )
  })
  if (overlaps) return false
  return imports[wildcard] === wildcardTarget
}

type GeneratedAlias = {
  specifier: string
  wildcard: string
  wildcardTarget: string
  exactTarget: string
}

function resolveGeneratedAlias(specifier: string): GeneratedAlias | null {
  const service = specifier.match(/^#services\/(account_kit_[A-Za-z0-9_]+)$/)
  if (service)
    return {
      specifier,
      wildcard: '#services/*',
      wildcardTarget: './app/services/*.js',
      exactTarget: `./app/services/${service[1]}.js`,
    }
  const middleware = specifier.match(/^#middleware\/(account_kit_[A-Za-z0-9_]+)$/)
  if (middleware)
    return {
      specifier,
      wildcard: '#middleware/*',
      wildcardTarget: './app/middleware/*.js',
      exactTarget: `./app/middleware/${middleware[1]}.js`,
    }
  return null
}

/** Verify every `#services/*` and `#middleware/*` alias emitted by planned files resolves in `package.json`. */
export async function planGeneratedPackageImports(
  changes: readonly SetupFileChange[],
  manifestText: string | undefined,
  diagnostics: SetupDiagnostic[]
): Promise<void> {
  const emitted = new Map<string, GeneratedAlias>()
  for (const change of changes) {
    if (!change.path.endsWith('.ts') || !change.content) continue
    let source
    try {
      source = await parseSetupSource(change.content)
    } catch {
      continue
    }
    const { ts } = source
    walk(source, (node) => {
      let specifier: string | null = null
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier))
        specifier = node.moduleSpecifier.text
      else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1 &&
        (ts.isStringLiteral(node.arguments[0]) ||
          ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
      )
        specifier = node.arguments[0].text
      if (!specifier || emitted.has(specifier)) return
      const alias = resolveGeneratedAlias(specifier)
      if (alias) emitted.set(specifier, alias)
    })
  }
  for (const { specifier, wildcard, wildcardTarget, exactTarget } of emitted.values()) {
    if (
      !hasConventionalSetupImport(manifestText, specifier, wildcard, wildcardTarget, exactTarget)
    ) {
      addSetupDiagnostic(
        diagnostics,
        'package.json',
        `Setup cannot resolve ${specifier} to ${exactTarget}`
      )
    }
  }
}
