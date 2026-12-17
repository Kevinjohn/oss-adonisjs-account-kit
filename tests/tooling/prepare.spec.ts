import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../../bin/prepare.ts', import.meta.url))

test.group('prepare', () => {
  test('says why when pnpm cannot be started', ({ cleanup }) => {
    // A copy whose package root has no build/ and a PATH without pnpm, as in an npm git install.
    const root = mkdtempSync(join(tmpdir(), 'prepare-'))
    cleanup(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, 'bin'))
    copyFileSync(script, join(root, 'bin', 'prepare.ts'))
    const result = spawnSync(
      process.execPath,
      ['--import', import.meta.resolve('@poppinss/ts-exec'), join(root, 'bin', 'prepare.ts')],
      { encoding: 'utf8', env: { ...process.env, PATH: '' } }
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /\[prepare\] spawnSync pnpm ENOENT/)
  })

  test('rebuilds a partial build and skips only after compile completes', ({ cleanup }) => {
    const root = mkdtempSync(join(tmpdir(), 'prepare-'))
    cleanup(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, 'bin'))
    mkdirSync(join(root, 'build'))
    mkdirSync(join(root, 'bin-tools'))
    mkdirSync(join(root, 'src'))
    mkdirSync(join(root, 'stubs'))
    writeFileSync(join(root, 'src', 'service.ts'), 'export const value = 1')
    writeFileSync(join(root, 'stubs', 'account.stub'), 'Account template')
    copyFileSync(script, join(root, 'bin', 'prepare.ts'))
    writeFileSync(join(root, 'build', 'index.js'), '')

    const calls = join(root, 'calls')
    const pnpm = join(root, 'bin-tools', 'pnpm')
    writeFileSync(
      pnpm,
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PREPARE_CALLS"\nif [ "$3" = compile ]; then exit "$PREPARE_COMPILE_EXIT"; fi\n'
    )
    chmodSync(pnpm, 0o755)

    const runPrepare = (compileExit = 0) =>
      spawnSync(
        process.execPath,
        ['--import', import.meta.resolve('@poppinss/ts-exec'), join(root, 'bin', 'prepare.ts')],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: join(root, 'bin-tools'),
            PREPARE_CALLS: calls,
            PREPARE_COMPILE_EXIT: String(compileExit),
          },
        }
      )

    const firstRun = runPrepare()
    assert.equal(firstRun.status, 0, firstRun.stderr)
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [
      '--config.enable-pre-post-scripts=false run compile',
    ])
    assert.equal(existsSync(join(root, 'build', '.prepare-complete')), true)

    const secondRun = runPrepare()
    assert.equal(secondRun.status, 0, secondRun.stderr)
    assert.match(secondRun.stderr, /build\/ present, nothing to compile/)
    assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 1)

    // Detect a same-length edit to the source.
    writeFileSync(join(root, 'src', 'service.ts'), 'export const value = 2')
    const changedSource = runPrepare()
    assert.equal(changedSource.status, 0, changedSource.stderr)
    assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 2)

    rmSync(join(root, 'stubs', 'account.stub'))
    const removedTemplate = runPrepare()
    assert.equal(removedTemplate.status, 0, removedTemplate.stderr)
    assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 3)

    writeFileSync(join(root, 'build', '.prepare-complete'), '')
    const legacy = runPrepare()
    assert.equal(legacy.status, 0, legacy.stderr)
    assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 4)

    writeFileSync(join(root, 'stubs', 'account.stub'), 'Updated template')
    const failed = runPrepare(7)
    assert.equal(failed.status, 7)
    assert.equal(existsSync(join(root, 'build', '.prepare-complete')), false)
    const recovered = runPrepare()
    assert.equal(recovered.status, 0, recovered.stderr)
    assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 6)

    writeFileSync(join(root, 'tsconfig.build.json'), '{"extends":"./tsconfig.json"}')
    const changedBuildConfig = runPrepare()
    assert.equal(changedBuildConfig.status, 0, changedBuildConfig.stderr)
    assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 7)
  })
})
