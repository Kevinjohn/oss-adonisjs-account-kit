import { test } from '@japa/runner'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyOverlay } from '../../bin/demos/copy_overlay.ts'

const overlay = fileURLToPath(new URL('../../bin/demos/overlay/', import.meta.url))

test.group('demo overlay', () => {
  test('copies templates recursively and removes their suffix in the app', async ({ assert }) => {
    const root = await mkdtemp(join(tmpdir(), 'account-kit-demo-overlay-'))
    try {
      copyOverlay(overlay, root)
      for (const name of ['config/account_kit', 'start/account_kit_routes']) {
        const template = await readFile(join(overlay, `${name}.ts.stub`))
        assert.deepEqual(await readFile(join(root, `${name}.ts`)), template)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
