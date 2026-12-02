import { RuntimeException } from '@adonisjs/core/exceptions'
import type { SetupDiagnostic, SetupFileChange, SetupInspection } from './types.ts'
import {
  getDefaultImportName,
  hasUnsafeObjectEntries,
  hasUnsafeBindingReferences,
  parseSetupSource,
  extractLazyImportPath,
  callArray,
  type SetupSource,
} from './ts_source.ts'
import type * as TypeScript from 'typescript'
import { addSetupDiagnostic } from './shared.ts'

export function isSafeKernelService(
  source: SetupSource,
  module: string,
  binding: string,
  array: TypeScript.ArrayLiteralExpression
): boolean {
  const { ts } = source
  return (
    getDefaultImportName(source, module) === binding &&
    !hasUnsafeBindingReferences(source, binding, (call) => {
      const method =
        ts.isPropertyAccessExpression(call.expression) &&
        ts.isIdentifier(call.expression.expression) &&
        call.expression.expression.text === binding
          ? call.expression.name.text
          : null
      if (method === 'use')
        return (
          call.arguments.length === 1 &&
          call.arguments[0] === array &&
          ts.isExpressionStatement(call.parent) &&
          call.parent.parent === source.file
        )
      if (binding === 'server' && method === 'errorHandler')
        return (
          call.arguments.length === 1 &&
          Boolean(extractLazyImportPath(source, call.arguments[0])) &&
          ts.isExpressionStatement(call.parent) &&
          call.parent.parent === source.file
        )
      if (binding === 'router' && method === 'named')
        return (
          call.arguments.length === 1 &&
          ts.isObjectLiteralExpression(call.arguments[0]) &&
          !hasUnsafeObjectEntries(source, call.arguments[0]) &&
          call.arguments[0].properties.every(
            (property) =>
              ts.isPropertyAssignment(property) &&
              Boolean(extractLazyImportPath(source, property.initializer))
          ) &&
          ts.isVariableDeclaration(call.parent) &&
          ts.isIdentifier(call.parent.name) &&
          call.parent.name.text === 'middleware' &&
          ts.isVariableDeclarationList(call.parent.parent) &&
          Boolean(call.parent.parent.flags & ts.NodeFlags.Const) &&
          ts.isVariableStatement(call.parent.parent.parent) &&
          call.parent.parent.parent.parent === source.file
        )
      return false
    })
  )
}

export function insertAfterArrayElement(
  source: SetupSource,
  array: TypeScript.ArrayLiteralExpression,
  index: number,
  importPath: string
): string {
  const element = array.elements[index]
  const next = array.elements[index + 1]
  const limit = next ? next.getStart(source.file) : array.getEnd() - 1
  const between = source.text.slice(element.getEnd(), limit)
  const { ts } = source
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    between
  )
  let comma = -1
  let trailingLineEnd = -1
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token === ts.SyntaxKind.CommaToken) {
      comma = scanner.getTokenStart()
      trailingLineEnd = -1
    }
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia &&
      !/[\r\n\u2028\u2029]/.test(between.slice(comma + 1, scanner.getTokenStart()))
    ) {
      const end = scanner.getTextPos()
      if (end < between.length)
        trailingLineEnd = end + (between.slice(end, end + 2) === '\r\n' ? 2 : 1)
    }
  }
  const elementEnd = element.getEnd()
  const withComma =
    comma < 0 ? source.text.slice(0, elementEnd) + ',' + source.text.slice(elementEnd) : source.text
  const at =
    elementEnd +
    (trailingLineEnd >= 0 ? trailingLineEnd + (comma < 0 ? 1 : 0) : comma < 0 ? 1 : comma + 1)
  const entry = `  () => import('${importPath}'),`
  const insertion = trailingLineEnd >= 0 ? `${entry}\n` : `\n${entry}`
  return withComma.slice(0, at) + insertion + withComma.slice(at)
}

export async function planRouterMiddleware(
  state: SetupInspection,
  diagnostics: SetupDiagnostic[],
  session: boolean
) {
  const path = 'start/kernel.ts'
  const previous = state.files[path]
  if (!previous) {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Expected one conventional router.use array in start/kernel.ts'
    )
    return
  }
  let content = previous
  let source: SetupSource
  try {
    source = await parseSetupSource(content)
  } catch {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Router middleware source must be valid TypeScript before setup'
    )
    return
  }
  let array = callArray(source, 'router', 'use')
  const server = callArray(source, 'server', 'use')
  if (
    !array ||
    !server ||
    !isSafeKernelService(source, '@adonisjs/core/services/router', 'router', array) ||
    !isSafeKernelService(source, '@adonisjs/core/services/server', 'server', server)
  ) {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Expected one conventional server.use and router.use array in start/kernel.ts'
    )
    return
  }
  const body = '@adonisjs/core/bodyparser_middleware'
  const ordered = [
    body,
    ...(session
      ? ['@adonisjs/session/session_middleware', '@adonisjs/shield/shield_middleware']
      : []),
    '@adonisjs/auth/initialize_auth_middleware',
  ]
  if (
    server.elements.some((entry) =>
      ordered.slice(1).includes(extractLazyImportPath(source, entry) ?? '')
    )
  ) {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Account middleware already appears in server.use; move it to the ordered router.use stack manually'
    )
    return
  }
  const paths = array.elements.map((entry) => extractLazyImportPath(source, entry))
  if (
    paths.some((name) => name === null) ||
    paths.filter((name) => name === body).length !== 1 ||
    ordered.some((name) => paths.filter((entry) => entry === name).length > 1)
  ) {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Router middleware layout is ambiguous; preserve body parser, session, Shield, then auth order manually'
    )
    return
  }
  const existing = ordered.map((name) => paths.indexOf(name)).filter((index) => index >= 0)
  if (existing.some((index, position) => position > 0 && index <= existing[position - 1])) {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Existing router middleware order is unsafe; require body parser, session, Shield, then auth'
    )
    return
  }
  for (let position = 1; position < ordered.length; position++) {
    const currentPaths = array.elements.map((entry) => extractLazyImportPath(source, entry))
    if (currentPaths.includes(ordered[position])) continue
    const preceding = currentPaths.indexOf(ordered[position - 1])
    if (preceding < 0) throw new RuntimeException('Missing previously planned router middleware')
    content = insertAfterArrayElement(source, array, preceding, ordered[position])
    try {
      source = await parseSetupSource(content)
    } catch {
      addSetupDiagnostic(
        diagnostics,
        path,
        'Router middleware layout cannot be changed safely; use a complete import expression before setup'
      )
      return
    }
    array = callArray(source, 'router', 'use')
    if (!array) {
      addSetupDiagnostic(
        diagnostics,
        path,
        'Router middleware layout cannot be changed safely; use a conventional array before setup'
      )
      return
    }
  }
  return {
    path,
    action: content === previous ? 'unchanged' : 'update',
    expected: previous,
    content,
    reason: 'Keep account middleware after body parsing on registered routes',
  } satisfies SetupFileChange
}

export async function planServerProofMiddleware(
  change: SetupFileChange,
  diagnostics: SetupDiagnostic[]
) {
  const { path, content: previous } = change
  let source: SetupSource | null = null
  try {
    if (previous) source = await parseSetupSource(previous)
  } catch {
    /* report supported shape below */
  }
  const array = source && callArray(source, 'server', 'use')
  if (
    !previous ||
    !source ||
    !array ||
    !isSafeKernelService(source, '@adonisjs/core/services/server', 'server', array)
  ) {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Expected one conventional server.use array before router middleware'
    )
    return
  }
  const name = '#middleware/account_kit_proof_headers_middleware'
  const proofPosition = array.elements.findIndex(
    (entry) => extractLazyImportPath(source, entry) === name
  )
  if (proofPosition === 0) return
  if (proofPosition > 0) {
    addSetupDiagnostic(
      diagnostics,
      path,
      'Move proof response headers to the first server.use position, before body parsing or terminating middleware'
    )
    return
  }
  const at = array.getStart(source.file) + 1
  const content = previous.slice(0, at) + `\n  () => import('${name}'),` + previous.slice(at)
  change.content = content
  change.action = 'update'
  change.reason += '; install early proof response headers'
}
