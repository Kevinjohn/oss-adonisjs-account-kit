import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { createRecipeReplay } from '../../bin/helpers/recipe/replay.ts'

const summary = (passed: number, skipped: number) =>
  JSON.stringify({
    aggregates: { total: passed + skipped, passed, failed: 0, regression: 0, skipped, todo: 0 },
    failedTestsTitles: [],
    hasError: false,
  })

test('retained recipe replay checks results, forwards output and preserves process failures', async ({
  assert,
  cleanup,
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'recipe-replay-'))
  cleanup(() => rm(directory, { recursive: true, force: true }))
  const appRoot = join(directory, 'app')
  const binaryDir = join(directory, 'bin')
  await mkdir(appRoot)
  await mkdir(binaryDir)
  const replay = join(directory, 'rerun.ts')
  await writeFile(
    replay,
    createRecipeReplay(appRoot, ['test', '--files=example.spec.ts', '--reporters=ndjson'])
  )
  await copyFile(
    new URL('../../bin/helpers/recipe/test_result.ts', import.meta.url),
    join(directory, 'test_result.ts')
  )
  await writeFile(
    join(binaryDir, 'pnpm'),
    `#!/bin/sh
printf '%s\\n' "$OUTPUT"
printf 'diagnostic %s\\n' "$*" >&2
exit "$STATUS"
`,
    { mode: 0o755 }
  )
  const run = async (output: string, status = 0, path = binaryDir) => {
    await writeFile(
      join(directory, 'test-environment.json'),
      JSON.stringify({ PATH: path, OUTPUT: output, STATUS: String(status) })
    )
    return spawnSync(process.execPath, [replay], { encoding: 'utf8' })
  }
  const success = await run(summary(1, 0))
  assert.equal(success.status, 0, success.stderr)
  assert.include(success.stdout, summary(1, 0))
  assert.include(success.stderr, 'diagnostic test --files=example.spec.ts --reporters=ndjson')
  for (const output of [summary(0, 0), summary(0, 1), summary(1, 1)]) {
    const failed = await run(output)
    assert.equal(failed.status, 1)
    assert.include(failed.stdout, output)
    assert.include(failed.stderr, 'every test passing')
  }
  const empty = await run('')
  assert.equal(empty.status, 1)
  assert.include(empty.stderr, 'Expected one Japa summary')
  const malformed = await run('{"aggregates":')
  assert.equal(malformed.status, 1)
  assert.include(malformed.stderr, 'SyntaxError')
  const failedProcess = await run(summary(1, 0), 9)
  assert.equal(failedProcess.status, 9)
  assert.include(failedProcess.stderr, 'diagnostic')
  const missing = await run('', 0, join(directory, 'missing'))
  assert.equal(missing.status, 1)
  assert.include(missing.stderr, 'ENOENT')
}).timeout(30_000)
