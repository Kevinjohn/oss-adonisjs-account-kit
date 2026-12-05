import { sourceComments } from './strip_source_comments.ts'
import type { SetupSource } from './ts_source.ts'
import { resolveEnvironmentNameFromGetter } from './selected_environment.ts'
import { computeOwnedDigest, parseOwnedFileMarker } from './owned_file_marker.ts'
import {
  getDefaultImportName,
  getDirectProperty,
  isExactCall,
  hasUnsafeObjectEntries,
  getImportedBindingName,
  parseSetupSource,
  inspectTopLevelConfig,
  walk,
} from './ts_source.ts'

export { inspectSelectedSessionStore } from './session_diagnostics.ts'

const sessionConfigPath = 'config/session.ts'

const sessionImportBody =
  "import { protectManagedSessionConfig } from '@kevinjohn/adonisjs-account-kit/http'\n"

const sessionImport = `// account-kit:session-import:start\n${sessionImportBody}// account-kit:session-import:end\n`

const selectionStart = '// account-kit:session-selection:start\n'

const selectionEnd = '\n// account-kit:session-selection:end\n'

const exportStart = '// account-kit:session-export:start\n'

const exportEnd = '// account-kit:session-export:end\n'

export interface NativeSessionConfiguration {
  configStart: number
  exportStartIndex: number
  /** End of the exported `sessionConfig` name, whatever spacing or comments precede it. */
  exportNameEnd: number
  originalStore: string
  storeStart: number
  /** Server-side stores the managed wrapper accepts; the cookie store is never one. */
  allowedStores: Array<{ name: string; kind: string }>
  selectedName: string | null
  selected: { name: string; kind: string } | null
  /** The `stores.<kind>()` factory of the selected entry, cookie included. */
  selectedKind: string | null
}

/** The `stores` factories that keep session data on the server. */
const serverStores = ['database', 'dynamodb', 'file', 'memory', 'redis']

export async function inspectNativeSessionConfiguration(
  text: string,
  root: string,
  env?: NodeJS.ProcessEnv
): Promise<NativeSessionConfiguration | null> {
  return inspectNativeSessionSource(await parseSetupSource(text), root, env)
}

async function inspectNativeSessionSource(
  source: SetupSource,
  root: string,
  env?: NodeJS.ProcessEnv
): Promise<NativeSessionConfiguration | null> {
  const { ts, file } = source
  const defineConfigName = getImportedBindingName(source, '@adonisjs/session', 'defineConfig')
  const storesName = getImportedBindingName(source, '@adonisjs/session', 'stores')
  if (!defineConfigName || !storesName) return null
  const target = inspectTopLevelConfig(source, defineConfigName)
  if (!target?.declaration || hasUnsafeObjectEntries(source, target.object)) return null
  const declaration = target.declaration
  if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'sessionConfig') return null
  if (!ts.isVariableStatement(declaration.parent.parent)) return null
  if (!(declaration.parent.flags & ts.NodeFlags.Const)) return null
  const store = getDirectProperty(source, target.object, 'store')
  const stores = getDirectProperty(source, target.object, 'stores')
  if (!store || !stores || !ts.isObjectLiteralExpression(stores.initializer)) return null
  if (hasUnsafeObjectEntries(source, stores.initializer)) return null
  const allowedStores: NativeSessionConfiguration['allowedStores'] = []
  const kinds = new Map<string, string>()
  for (const property of stores.initializer.properties) {
    if (!ts.isPropertyAssignment(property)) return null
    const name =
      ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
        ? property.name.text
        : null
    if (!name) return null
    for (const kind of [...serverStores, 'cookie']) {
      if (!isExactCall(source, property.initializer, storesName, kind)) continue
      kinds.set(name, kind)
      if (kind !== 'cookie') allowedStores.push({ name, kind })
    }
  }
  let selectedName: string | null = null
  if (ts.isStringLiteral(store.initializer)) selectedName = store.initializer.text
  else {
    const name = await resolveEnvironmentNameFromGetter(
      source,
      root,
      getDefaultImportName(source, '#start/env'),
      store.initializer,
      undefined,
      env
    )
    if (name === undefined) return null
    selectedName = name
  }
  let unsafe = false
  walk(source, (node) => {
    if (!ts.isIdentifier(node)) return
    if (node.text === storesName) {
      if (
        ts.isImportSpecifier(node.parent) ||
        (ts.isPropertyAssignment(node.parent) && node.parent.name === node)
      )
        return
      const property = node.parent
      const call = property.parent
      if (
        ts.isPropertyAccessExpression(property) &&
        property.expression === node &&
        ts.isCallExpression(call) &&
        call.expression === property &&
        call.getStart(file) > stores.initializer.getStart(file) &&
        call.getEnd() < stores.initializer.getEnd()
      )
        return
      unsafe = true
    }
    if (
      node.text === 'sessionConfig' &&
      node !== declaration.name &&
      node !== target.exportAssignment.expression
    )
      unsafe = true
  })
  if (unsafe) return null
  const selected = allowedStores.find(({ name }) => name === selectedName) ?? null
  return {
    configStart: declaration.parent.parent.getStart(file),
    exportStartIndex: target.exportAssignment.getStart(file),
    exportNameEnd: target.exportAssignment.expression.getEnd(),
    originalStore: store.initializer.getText(file),
    storeStart: store.initializer.getStart(file),
    allowedStores,
    selectedName,
    selected,
    selectedKind: (selectedName && kinds.get(selectedName)) ?? null,
  }
}

export function computeSessionBlocksDigest(
  importBody: string,
  selectionBody: string,
  exportBody: string
): string {
  return computeOwnedDigest(sessionConfigPath, `${importBody}\0${selectionBody}\0${exportBody}`)
}

export function renderManagedSessionConfig(
  source: string,
  inspected: NativeSessionConfiguration,
  importAt = 0,
  options: { includeMarker?: boolean; legacyMemoryGuard?: boolean } = {}
): string {
  const { configStart, exportStartIndex, exportNameEnd, originalStore, storeStart, allowedStores } =
    inspected
  const selector = 'accountKitSelectedSessionStore'
  const selectionBody = `const ${selector} = ${originalStore}`
  const selection = `${selectionStart}${selectionBody}${selectionEnd}`
  // 0.16.0 and earlier emitted the case-sensitive guard; unmarked blocks are recognised by it.
  const notProduction = options.legacyMemoryGuard
    ? "process.env.NODE_ENV !== 'production'"
    : "!['prod', 'production'].includes((process.env.NODE_ENV ?? '').toLowerCase())"
  const verify = allowedStores
    .map(({ name, kind }) =>
      kind === 'memory'
        ? `(${selector} === ${JSON.stringify(name)} && ${notProduction})`
        : `${selector} === ${JSON.stringify(name)}`
    )
    .join(' || ')
  const exportBody = `export default protectManagedSessionConfig(sessionConfig, {
  verifyStore: (actual) =>
    (${verify}) &&
    actual !== null &&
    typeof actual === 'object' &&
    ['read', 'write', 'destroy', 'touch'].every(
      (method) => typeof (actual as Record<string, unknown>)[method] === 'function'
    ),
})
`
  const marker =
    options.includeMarker === false
      ? ''
      : `// account-kit:owned sha256=${computeSessionBlocksDigest(sessionImportBody, `${selectionBody}\n`, exportBody)}\n`
  const wrappedExport = `${exportStart}${marker}${exportBody}${exportEnd}`
  return (
    source.slice(0, importAt) +
    sessionImport +
    source.slice(importAt, configStart) +
    selection +
    source.slice(configStart, storeStart) +
    selector +
    source.slice(storeStart + originalStore.length, exportStartIndex) +
    wrappedExport +
    source.slice(exportNameEnd)
  )
}

type SessionBaseline =
  | { kind: 'raw'; inspected: NativeSessionConfiguration | null }
  | { kind: 'managed'; base: string; inspected: NativeSessionConfiguration; importAt: number }
  | { kind: 'edited' }

/** Locate generated blocks by real comment trivia; marked blocks verify ownership by SHA-256 marker digest and unmarked blocks fall back to exact regeneration. */
export async function inspectSessionBaseline(
  parsed: SetupSource,
  root: string,
  inspectRaw: boolean,
  env?: NodeJS.ProcessEnv
): Promise<SessionBaseline> {
  const { ts, file, text } = parsed
  const comments = sourceComments(parsed)
  const markers = comments.filter(({ start, end }) =>
    /^\/\/ account-kit:session-(import|selection|export):(start|end)[ \t]*$/.test(
      text.slice(start, end)
    )
  )
  if (!markers.length)
    return {
      kind: 'raw',
      inspected: inspectRaw ? await inspectNativeSessionSource(parsed, root, env) : null,
    }
  const expected = [
    'import:start',
    'import:end',
    'selection:start',
    'selection:end',
    'export:start',
    'export:end',
  ]
  if (
    markers.length !== expected.length ||
    markers.some(
      ({ start, end }, index) =>
        text.slice(start, end) !== `// account-kit:session-${expected[index]}` || text[end] !== '\n'
    )
  )
    return { kind: 'edited' }
  const [importStart, importEnd, selectedStart, selectedEnd, wrappedStart, wrappedEnd] = markers
  const importBody = text.slice(importStart.end + 1, importEnd.start)
  const selectionBody = text.slice(selectedStart.end + 1, selectedEnd.start)
  const exportRaw = text.slice(wrappedStart.end + 1, wrappedEnd.start)
  const parsedMarker = parseOwnedFileMarker(sessionConfigPath, exportRaw)
  if (
    parsedMarker !== null &&
    parsedMarker.digest !== computeSessionBlocksDigest(importBody, selectionBody, parsedMarker.body)
  )
    return { kind: 'edited' }
  const declarations = file.statements
    .filter(ts.isVariableStatement)
    .flatMap((node) => [...node.declarationList.declarations])
  const selector = 'accountKitSelectedSessionStore'
  const selection = declarations.find(({ name }) => ts.isIdentifier(name) && name.text === selector)
  const config = declarations.find(
    ({ name }) => ts.isIdentifier(name) && name.text === 'sessionConfig'
  )?.initializer
  if (
    !selection?.initializer ||
    selection.getStart(file) <= selectedStart.end ||
    selection.getEnd() > selectedEnd.start ||
    !config ||
    !ts.isCallExpression(config) ||
    config.arguments.length !== 1 ||
    !ts.isObjectLiteralExpression(config.arguments[0])
  )
    return { kind: 'edited' }
  const store = getDirectProperty(parsed, config.arguments[0], 'store')
  if (
    !store ||
    !ts.isIdentifier(store.initializer) ||
    store.initializer.text !== selector ||
    store.getStart(file) <= selectedEnd.end ||
    store.getEnd() >= wrappedStart.start
  )
    return { kind: 'edited' }
  const base =
    text.slice(0, importStart.start) +
    text.slice(importEnd.end + 1, selectedStart.start) +
    text.slice(selectedEnd.end + 1, store.initializer.getStart(file)) +
    selection.initializer.getText(file) +
    text.slice(store.initializer.getEnd(), wrappedStart.start) +
    'export default sessionConfig' +
    text.slice(wrappedEnd.end + 1)
  const inspected = await inspectNativeSessionConfiguration(base, root, env)
  if (!inspected) return { kind: 'edited' }
  if (parsedMarker !== null)
    return { kind: 'managed', base, inspected, importAt: importStart.start }
  const unmarkedMatches = [false, true].some(
    (legacyMemoryGuard) =>
      renderManagedSessionConfig(base, inspected, importStart.start, {
        includeMarker: false,
        legacyMemoryGuard,
      }) === text
  )
  return unmarkedMatches
    ? { kind: 'managed', base, inspected, importAt: importStart.start }
    : { kind: 'edited' }
}
