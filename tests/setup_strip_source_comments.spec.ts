import { test } from '@japa/runner'
import { stripSourceComments } from '../src/setup/strip_source_comments.ts'

test('source inspection removes comments while preserving escaped and template literals', async ({
  assert,
}) => {
  const source = [
    'const url = "https://example.test/a//b"',
    String.raw`const message = 'it\'s /* literal */'`,
    'const template = `// literal ${ /* hidden */ value }`',
    '// web: sessionGuard({})',
    '/* api: tokensGuard({}) */',
  ].join('\n')
  const inspected = stripSourceComments(source, await import('typescript'))
  assert.equal(inspected.length, source.length)
  assert.include(inspected, 'https://example.test/a//b')
  assert.include(inspected, String.raw`'it\'s /* literal */'`)
  assert.match(inspected, /`\/\/ literal \$\{\s+value \}`/)
  assert.notInclude(inspected, 'web: sessionGuard')
  assert.notInclude(inspected, 'api: tokensGuard')
})

test('regex and template trivia keep their source offsets through unterminated EOF comments', async ({
  assert,
}) => {
  const regexp = 'const expression = /[//]/'
  const template = 'const label = `prefix ${expression} // literal tail`'
  const text = `${regexp} // hidden\n${template}\n/* unfinished\u2028comment`
  const output = stripSourceComments(text, await import('typescript'))
  assert.equal(output.length, text.length)
  assert.include(output, regexp)
  assert.include(output, template)
  assert.equal(output.indexOf('\u2028'), text.indexOf('\u2028'))
  assert.notInclude(output, 'hidden')
  assert.notInclude(output, 'unfinished')
})
