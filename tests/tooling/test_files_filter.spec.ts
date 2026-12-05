import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from '@japa/runner'
import { findUnmatchedFileFilters, parseFileFilters } from '../../bin/helpers/test_files_filter.ts'

const execFileAsync = promisify(execFile)
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

test.group('bin/test --files filter guard', () => {
  test('parses repeated, comma-separated and space-separated --files flags', ({ assert }) => {
    assert.deepEqual(
      parseFileFilters([
        '--files=a.spec.ts,b.spec.ts',
        '--files',
        'tooling/c.spec.ts',
        '--timeout=5000',
      ]),
      ['a.spec.ts', 'b.spec.ts', 'tooling/c.spec.ts']
    )
  })

  test('accepts every filter form Japa matches and rejects the rest', ({ assert }) => {
    const available = [
      '/repo/tests/managed_social_http.spec.ts',
      '/repo/tests/tooling/test_files_filter.spec.ts',
    ]
    assert.deepEqual(
      findUnmatchedFileFilters(
        [
          '--files=managed_social_http.spec.ts',
          '--files=tests/managed_social_http.spec.ts',
          '--files=/repo/tests/managed_social_http.spec.ts',
          '--files=managed_social_http',
          '--files=social_http',
          '--files=tooling/*',
          '--files=tooling/test_files_filter.spec.ts',
        ],
        available
      ),
      []
    )
    assert.deepEqual(
      findUnmatchedFileFilters(
        [
          '--files=managed_social_http.spec.ts',
          '--files=managed_http_social.spec.ts',
          '--files=managed_social_http.spec',
          '--files=./tests/managed_social_http.spec.ts',
          '--files=other/*',
        ],
        available
      ),
      [
        'managed_http_social.spec.ts',
        'managed_social_http.spec',
        './tests/managed_social_http.spec.ts',
        'other/*',
      ]
    )
  })

  test('bin/test runs an extensionless partial filter that Japa accepts', async ({ assert }) => {
    const run = await execFileAsync(
      process.execPath,
      [
        '--import=@poppinss/ts-exec',
        'bin/test.ts',
        '--files=test_files_filter',
        '--tests=parses repeated, comma-separated and space-separated --files flags',
      ],
      { cwd: repoRoot }
    )
    assert.match(run.stdout, /Tests\s+1 passed \(1\)/)
  })

  test('bin/test exits non-zero when a requested --files filter matches nothing', async ({
    assert,
  }) => {
    const failure = await execFileAsync(
      process.execPath,
      ['--import=@poppinss/ts-exec', 'bin/test.ts', '--files=does_not_exist.spec.ts'],
      { cwd: repoRoot }
    ).then(
      () => null,
      (error: { code?: number; stderr?: string }) => error
    )
    assert.equal(failure?.code, 1)
    assert.include(
      failure?.stderr ?? '',
      'No test file matched --files filter(s): does_not_exist.spec.ts'
    )
  })
})
