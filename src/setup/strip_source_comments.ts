import type * as TypeScript from 'typescript'
import type { SetupSource } from './ts_source.ts'

/** Locate comment trivia while preserving the parser's regex and template literal boundaries. */
export function sourceComments({ ts, file, text }: SetupSource) {
  const literalEnds = new Map<number, number>()
  const visit = (node: TypeScript.Node) => {
    if (
      ts.isRegularExpressionLiteral(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      literalEnds.set(node.getStart(file), node.getEnd())
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text)
  const comments: Array<{ start: number; end: number }> = []
  while (scanner.getTextPos() < text.length) {
    const literalEnd = literalEnds.get(scanner.getTextPos())
    if (literalEnd !== undefined) {
      scanner.setTextPos(literalEnd)
      continue
    }
    const token = scanner.scan()
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    )
      comments.push({ start: scanner.getTokenStart(), end: scanner.getTextPos() })
  }
  return comments
}

/** Remove comments without moving tokens, even if a final comment is unterminated. */
export function stripSourceComments(text: string, ts: SetupSource['ts']): string {
  const file = ts.createSourceFile(
    'application.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
  let result = ''
  let from = 0
  for (const { start, end } of sourceComments({ ts, file, text })) {
    result += text.slice(from, start) + text.slice(start, end).replace(/[^\r\n\u2028\u2029]/g, ' ')
    from = end
  }
  return result + text.slice(from)
}
