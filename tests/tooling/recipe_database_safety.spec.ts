import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from '@japa/runner'
import { verifyRecipeDatabase } from '../../bin/helpers/recipe/database.ts'

test('recipe fixtures require test mode and the selected starter SQLite database', async ({
  assert,
  cleanup,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'recipe-db-'))
  cleanup(() => rm(root, { recursive: true, force: true }))
  const app = { appRoot: pathToFileURL(root), inTest: true }
  const filename = join(root, 'tmp/db.sqlite3')
  await mkdir(join(root, 'tmp'))
  await writeFile(filename, '')
  const config = { client: 'better-sqlite3', connection: { filename } }
  const defaults = { app, environment: 'test', name: 'sqlite', config }
  const verify = (overrides: Partial<typeof defaults> = {}) => {
    const input = { ...defaults, ...overrides }
    return verifyRecipeDatabase(root, input.app, input.environment, input.name, input.config)
  }
  await verify()
  await assert.rejects(() => verify({ environment: 'development' }), /test mode/)
  await assert.rejects(() => verify({ app: { ...app, inTest: false } }), /test mode/)
  await assert.rejects(
    () => verify({ app: { ...app, appRoot: pathToFileURL(tmpdir()) } }),
    /application root/
  )
  await assert.rejects(() => verify({ name: 'postgres' }), /SQLite connection/)
  await assert.rejects(() => verify({ config: { ...config, client: 'pg' } }), /SQLite connection/)
  await assert.rejects(() => verify({ config: undefined }), /SQLite connection/)
  await assert.rejects(
    () => verify({ config: { ...config, connection: { filename: ':memory:' } } }),
    /scaffold database/
  )
})

test('recipe fixtures reject database links to a file outside the scaffold', async ({
  assert,
  cleanup,
}) => {
  const parent = await mkdtemp(join(tmpdir(), 'recipe-link-'))
  cleanup(() => rm(parent, { recursive: true, force: true }))
  const root = join(parent, 'app')
  const outside = join(parent, 'db.sqlite3')
  const filename = join(root, 'tmp/db.sqlite3')
  await mkdir(join(root, 'tmp'), { recursive: true })
  await writeFile(outside, '')
  const verify = () =>
    verifyRecipeDatabase(root, { appRoot: pathToFileURL(root), inTest: true }, 'test', 'sqlite', {
      client: 'better-sqlite3',
      connection: { filename },
    })
  await symlink(outside, filename)
  await assert.rejects(verify, /scaffold database/)
  await rm(filename)
  await link(outside, filename)
  await assert.rejects(verify, /isolated database file/)
})
