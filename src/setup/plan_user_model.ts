import { RuntimeException } from '@adonisjs/core/exceptions'
// Setup planning phase: static analysis of the selected Lucid user model.
import { lstat, readFile } from 'node:fs/promises'
import { requireSafeSetupPath } from './safe_path.ts'
import type { SetupChoices, SetupInspection, SetupDiagnostic } from './types.ts'
import {
  getDefaultImportName,
  isDirectClassBaseReference,
  isExactCall,
  hasUnsafeBindingReferences,
  getImportedBindingName,
  isTypeOnlyReference,
  parseSetupSource,
  unwrapStaticExpression,
  walk,
  type SetupSource,
} from './ts_source.ts'
import { E_ACCOUNT_KIT_INVALID_SETUP_SOURCE } from '../errors.ts'
import { addSetupDiagnostic } from './shared.ts'
import {
  inspectClassColumns,
  hasUnsafeStaticMetadata,
  listStaticMembers,
  hasUnsupportedClassRuntime,
} from './model_inspection.ts'
import { hasConventionalSetupImport } from './package_imports.ts'
import { inspectUserSchema } from './user_schema_inspection.ts'
import type * as TypeScript from 'typescript'

type ModelInheritance =
  | { kind: 'direct' }
  | { kind: 'composed-base'; reference: TypeScript.Identifier }
  | { kind: 'composed-schema' }
  | { kind: 'unresolved' }

function inspectModelInheritance(
  model: SetupSource,
  selected: TypeScript.ClassDeclaration | null
): ModelInheritance {
  const { ts } = model
  const baseModel = getImportedBindingName(model, '@adonisjs/lucid/orm', 'BaseModel')
  const schema = getImportedBindingName(model, '#database/schema', 'UserSchema')
  const compose = getImportedBindingName(model, '@adonisjs/core/helpers', 'compose')
  const authFinder = getImportedBindingName(model, '@adonisjs/auth/mixins/lucid', 'withAuthFinder')
  const hash = getDefaultImportName(model, '@adonisjs/core/services/hash')
  const heritage = selected?.heritageClauses?.find(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword
  )
  const extended = heritage?.types.length === 1 ? heritage.types[0].expression : null
  if (extended && ts.isIdentifier(extended) && extended.text === baseModel)
    return { kind: 'direct' }
  if (
    !extended ||
    !compose ||
    !authFinder ||
    !hash ||
    !ts.isCallExpression(extended) ||
    !ts.isIdentifier(extended.expression) ||
    extended.expression.text !== compose ||
    extended.arguments.length !== 2
  )
    return { kind: 'unresolved' }
  const [base, finder] = extended.arguments
  if (
    !ts.isIdentifier(base) ||
    !ts.isCallExpression(finder) ||
    !ts.isIdentifier(finder.expression) ||
    finder.expression.text !== authFinder ||
    finder.arguments.length !== 1 ||
    !ts.isIdentifier(finder.arguments[0]) ||
    finder.arguments[0].text !== hash ||
    hasUnsafeBindingReferences(model, compose, (call) => call === extended) ||
    hasUnsafeBindingReferences(model, authFinder, (call) => call === finder) ||
    hasUnsafeBindingReferences(
      model,
      hash,
      () => false,
      (reference) => reference === finder.arguments[0]
    )
  )
    return { kind: 'unresolved' }
  if (base.text === baseModel) return { kind: 'composed-base', reference: base }
  if (
    schema &&
    base.text === schema &&
    !hasUnsafeBindingReferences(
      model,
      schema,
      () => false,
      (reference) => reference === base
    )
  )
    return { kind: 'composed-schema' }
  return { kind: 'unresolved' }
}

export async function planUserModel(
  choices: SetupChoices,
  state: SetupInspection,
  diagnostics: SetupDiagnostic[]
): Promise<void> {
  if (
    choices.user.adapter !== 'lucid' ||
    !/^#models\/[A-Za-z_][A-Za-z0-9_/]*$/.test(choices.user.model) ||
    choices.user.model.includes('//')
  ) {
    return
  }
  const modelPath = `app/models/${choices.user.model.slice('#models/'.length)}.ts`
  try {
    if (
      !hasConventionalSetupImport(
        state.files['package.json'],
        choices.user.model,
        '#models/*',
        './app/models/*.js',
        `./${modelPath.slice(0, -3)}.js`
      )
    )
      addSetupDiagnostic(
        diagnostics,
        'user.model',
        `Setup cannot resolve ${choices.user.model} to the inspected model`
      )
    const modelFile = await requireSafeSetupPath(state.root, modelPath)
    const modelStat = await lstat(modelFile)
    if (!modelStat.isFile())
      throw new RuntimeException(`Setup cannot inspect non-regular model ${modelPath}`)
    const model = await parseSetupSource(await readFile(modelFile, 'utf8'))
    const { ts } = model
    const classes = model.file.statements.filter(
      (node): node is TypeScript.ClassDeclaration =>
        ts.isClassDeclaration(node) &&
        Boolean(
          node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
        ) &&
        Boolean(node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword))
    )
    const selectedClass = classes.length === 1 ? classes[0] : null
    const baseModelBinding = getImportedBindingName(model, '@adonisjs/lucid/orm', 'BaseModel')
    const providerBinding = getImportedBindingName(
      model,
      '@adonisjs/auth/access_tokens',
      'DbAccessTokensProvider'
    )
    if (
      !selectedClass ||
      !selectedClass.heritageClauses?.some(
        (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword
      )
    )
      addSetupDiagnostic(
        diagnostics,
        'user.model',
        'Selected Lucid model must expose a default model class'
      )
    const listModelStaticMembers = (name: string) => listStaticMembers(model, selectedClass, name)
    const unsafeMetadata = hasUnsafeStaticMetadata(model, selectedClass, [
      'table',
      'connection',
      'primaryKey',
      'namingStrategy',
      'accessTokens',
    ])
    let mutatedModel = false
    const nativeProvider = listModelStaticMembers('accessTokens')[0]
    const nativeProviderCall =
      nativeProvider && ts.isPropertyDeclaration(nativeProvider)
        ? nativeProvider.initializer && unwrapStaticExpression(model, nativeProvider.initializer)
        : undefined
    const supportedTokenProvider = Boolean(
      nativeProviderCall &&
      providerBinding &&
      isExactCall(model, nativeProviderCall, providerBinding, 'forModel') &&
      nativeProviderCall.arguments.length === 1 &&
      ts.isIdentifier(nativeProviderCall.arguments[0]) &&
      nativeProviderCall.arguments[0].text === selectedClass?.name?.text &&
      !hasUnsafeBindingReferences(
        model,
        providerBinding,
        (call) =>
          call === nativeProviderCall && isExactCall(model, call, providerBinding, 'forModel')
      )
    )
    const isSafeSelfReference = (node: TypeScript.Identifier) =>
      Boolean(
        node.parent &&
        ts.isCallExpression(node.parent) &&
        node.parent.arguments.length === 1 &&
        node.parent.arguments[0] === node &&
        node.parent === nativeProviderCall &&
        providerBinding &&
        isExactCall(model, node.parent, providerBinding, 'forModel') &&
        !hasUnsafeBindingReferences(
          model,
          providerBinding,
          (call) =>
            call === nativeProviderCall && isExactCall(model, call, providerBinding, 'forModel')
        )
      )
    if (selectedClass?.name)
      walk(model, (node) => {
        if (
          ts.isIdentifier(node) &&
          node.text === selectedClass.name!.text &&
          node !== selectedClass.name &&
          !isTypeOnlyReference(model, node) &&
          !isSafeSelfReference(node)
        )
          mutatedModel = true
      })
    if (
      unsafeMetadata ||
      mutatedModel ||
      (selectedClass && hasUnsupportedClassRuntime(model, selectedClass, 'model'))
    )
      addSetupDiagnostic(
        diagnostics,
        'user.model',
        'Model static metadata or later class references require manual review before generated migrations'
      )
    if (choices.authentication?.strategy === 'access_tokens' && !supportedTokenProvider)
      addSetupDiagnostic(
        diagnostics,
        'user.model',
        'Token guard model must initialize accessTokens with the supported DbAccessTokensProvider.forModel(User) provider'
      )
    const inheritance = inspectModelInheritance(model, selectedClass)
    if (
      baseModelBinding &&
      hasUnsafeBindingReferences(
        model,
        baseModelBinding,
        () => false,
        (reference) =>
          (isDirectClassBaseReference(model, reference) &&
            reference.parent.parent.parent === selectedClass) ||
          (inheritance.kind === 'composed-base' && reference === inheritance.reference)
      )
    )
      addSetupDiagnostic(
        diagnostics,
        'user.connection',
        'Resolve imported BaseModel origins before generated migrations'
      )
    const schema =
      inheritance.kind === 'composed-schema'
        ? await inspectUserSchema(state.root, state.files['package.json'], diagnostics)
        : null
    const listInheritedStaticMembers = (name: string) =>
      schema?.kind === 'resolved'
        ? listStaticMembers(schema.schemaSource, schema.schemaClass, name)
        : []
    const modelColumns = selectedClass ? inspectClassColumns(model, selectedClass) : null
    const inheritedColumns =
      schema?.kind === 'resolved'
        ? inspectClassColumns(schema.schemaSource, schema.schemaClass)
        : null
    const matchesPrimaryKeyMember = (member: TypeScript.Node | undefined) =>
      member &&
      ts.isPropertyDeclaration(member) &&
      member.initializer &&
      ts.isStringLiteral(member.initializer) &&
      member.initializer.text === 'id'
    const declaredKeys = [
      ...listModelStaticMembers('primaryKey'),
      ...listInheritedStaticMembers('primaryKey'),
    ]
    if (
      declaredKeys.some((member) => !matchesPrimaryKeyMember(member)) ||
      listModelStaticMembers('namingStrategy').length ||
      listInheritedStaticMembers('namingStrategy').length
    )
      addSetupDiagnostic(
        diagnostics,
        'user.idType',
        'Resolve the model primary key and naming strategy before generating migrations'
      )
    if (modelColumns?.unsafe || inheritedColumns?.unsafe)
      addSetupDiagnostic(
        diagnostics,
        'user.idType',
        'Resolve model column decorators before generating migrations'
      )
    if (selectedClass && modelColumns) {
      const effective = new Map([
        ...(inheritedColumns?.columns ?? new Map()),
        ...modelColumns.columns,
      ])
      const primary = [...effective.entries()].filter(([, value]) => value.primary)
      const id = effective.get('id')
      const expectedType =
        choices.user.idType === 'integer'
          ? ts.SyntaxKind.NumberKeyword
          : ts.SyntaxKind.StringKeyword
      if (
        !id ||
        !id.primary ||
        id.physical !== 'id' ||
        primary.length !== 1 ||
        primary[0][0] !== 'id' ||
        id.declaration.type?.kind !== expectedType
      )
        addSetupDiagnostic(
          diagnostics,
          'user.idType',
          'Model must expose one physical id primary column with the selected TypeScript id type'
        )
    }
    const ownTable = listModelStaticMembers('table')
    const tableMember = ownTable.length ? ownTable : listInheritedStaticMembers('table')
    const tableInitializer =
      tableMember.length === 1 && ts.isPropertyDeclaration(tableMember[0])
        ? tableMember[0].initializer
        : undefined
    const table =
      tableInitializer && ts.isStringLiteral(tableInitializer) ? tableInitializer.text : null
    if (tableMember.length && !table)
      addSetupDiagnostic(
        diagnostics,
        'user.table',
        'Resolve the inherited or declared model table before generating migrations'
      )
    if (table && table !== choices.user.table)
      addSetupDiagnostic(
        diagnostics,
        'user.table',
        `Model table ${table} differs from selected ${choices.user.table}`
      )
    if (
      listModelStaticMembers('connection').length ||
      listInheritedStaticMembers('connection').length
    )
      addSetupDiagnostic(
        diagnostics,
        'user.connection',
        'Selected Lucid model must not declare an explicit connection override'
      )
    if (!table && selectedClass?.name?.text !== 'User')
      addSetupDiagnostic(
        diagnostics,
        'user.table',
        'Confirm the final model table mapping before generated migrations'
      )
    if (!table && choices.user.table !== 'users')
      addSetupDiagnostic(
        diagnostics,
        'user.table',
        'Default Lucid User table is users; declare a model-owned table for another name'
      )
    if (
      listInheritedStaticMembers('table').length &&
      listInheritedStaticMembers('table').some(
        (member) =>
          ts.isPropertyDeclaration(member) &&
          member.initializer &&
          !ts.isStringLiteral(member.initializer)
      )
    )
      addSetupDiagnostic(
        diagnostics,
        'user.table',
        'Resolve schema table evaluation before generated migrations'
      )
    if (
      inheritance.kind === 'unresolved' ||
      (inheritance.kind === 'composed-schema' && schema?.kind !== 'resolved')
    )
      addSetupDiagnostic(
        diagnostics,
        'user.connection',
        'Resolve the imported Lucid BaseModel inheritance before using this model for generated migrations'
      )
  } catch (error) {
    if (error instanceof E_ACCOUNT_KIT_INVALID_SETUP_SOURCE)
      addSetupDiagnostic(
        diagnostics,
        'user.model',
        `Setup cannot inspect ${modelPath}; fix its TypeScript errors first`
      )
    else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    else addSetupDiagnostic(diagnostics, 'user.model', `${modelPath} was not found`)
  }
}
