import { sourceComments } from '../../src/setup/strip_source_comments.ts'
import type { SetupSource } from '../../src/setup/ts_source.ts'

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
