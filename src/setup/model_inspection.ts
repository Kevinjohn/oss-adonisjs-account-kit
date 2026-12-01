import {
  isExactCall,
  getImportedBindingName,
  unwrapStaticExpression,
  type SetupSource,
} from './ts_source.ts'
import type * as TypeScript from 'typescript'

export { inspectClassColumns } from './model_column_inspection.ts'
export type { InspectedColumn } from './model_column_inspection.ts'

/** Keep automatic model inspection within declarations whose class evaluation is understood. */
export function hasUnsupportedClassRuntime(
  source: SetupSource,
  selected: TypeScript.ClassDeclaration,
  kind: 'model' | 'schema'
): boolean {
  const { ts } = source
  const schema = kind === 'schema'
  if (ts.canHaveDecorators(selected) && ts.getDecorators(selected)?.length) return true
  const provider = getImportedBindingName(
    source,
    '@adonisjs/auth/access_tokens',
    'DbAccessTokensProvider'
  )
  for (const member of selected.members) {
    if (ts.isConstructorDeclaration(member) || ts.isClassStaticBlockDeclaration(member)) return true
    const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined
    const decorators = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : []
    if (decorators.length && !ts.isPropertyDeclaration(member)) return true
    const staticMember = modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword
    )
    if (!staticMember) {
      if (
        (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
        ts.isIdentifier(member.name) &&
        member.name.text === 'id'
      )
        return true
      if (
        ts.isPropertyDeclaration(member) &&
        member.initializer &&
        !(
          schema &&
          ts.isIdentifier(member.name) &&
          member.name.text === '$columns' &&
          ts.isPropertyAccessExpression(member.initializer) &&
          ts.isIdentifier(member.initializer.expression) &&
          member.initializer.expression.text === selected.name?.text &&
          member.initializer.name.text === '$columns'
        )
      )
        return true
      continue
    }
    if (!ts.isPropertyDeclaration(member) || !ts.isIdentifier(member.name)) return true
    const name = member.name.text
    if (['table', 'connection', 'primaryKey', 'namingStrategy'].includes(name)) continue
    if (schema && name === '$columns') {
      const initializer = member.initializer && unwrapStaticExpression(source, member.initializer)
      if (
        !initializer ||
        !ts.isArrayLiteralExpression(initializer) ||
        initializer.elements.some((element) => !ts.isStringLiteral(element))
      )
        return true
      continue
    }
    if (!schema && name === 'accessTokens') {
      const initializer = member.initializer && unwrapStaticExpression(source, member.initializer)
      if (
        initializer &&
        (ts.isIdentifier(initializer) ||
          (ts.isObjectLiteralExpression(initializer) && initializer.properties.length === 0))
      )
        continue
      if (
        initializer &&
        provider &&
        isExactCall(source, initializer, provider, 'forModel') &&
        initializer.arguments.length === 1 &&
        ts.isIdentifier(initializer.arguments[0]) &&
        initializer.arguments[0].text === selected.name?.text
      )
        continue
    }
    return true
  }
  return false
}

/** Static property declarations of a class with the given name. */
export function listStaticMembers(
  source: SetupSource,
  selected: TypeScript.ClassDeclaration | null | undefined,
  name: string
): TypeScript.ClassElement[] {
  const { ts } = source
  return (
    selected?.members.filter(
      (member) =>
        ts.isPropertyDeclaration(member) &&
        Boolean(
          member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
        ) &&
        (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
        member.name.text === name
    ) ?? []
  )
}

/** Static blocks, computed or accessor-style static metadata, or duplicated metadata need review. */
export function hasUnsafeStaticMetadata(
  source: SetupSource,
  selected: TypeScript.ClassDeclaration | null | undefined,
  metadataNames: readonly string[]
): boolean {
  const { ts } = source
  return Boolean(
    selected?.members.some((member) => {
      if (ts.isClassStaticBlockDeclaration(member)) return true
      if (
        !ts.canHaveModifiers(member) ||
        !ts.getModifiers(member)?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
      )
        return false
      const name = member.name
      if (!name) return false
      if (ts.isComputedPropertyName(name)) return true
      return (
        !ts.isPropertyDeclaration(member) &&
        (ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
        metadataNames.includes(name.text)
      )
    }) || metadataNames.some((name) => listStaticMembers(source, selected, name).length > 1)
  )
}
