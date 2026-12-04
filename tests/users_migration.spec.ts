import { migrationStubPath } from '../src/setup/migration_paths.ts'
import { test } from '@japa/runner'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { migrationTemplateData } from '../configure.ts'
import { useTestApp } from './helpers/app.ts'

test.group('users migration', (group) => {
  const kit = useTestApp(group)

  async function loadMigration() {
    const destination = join(kit.migrationDirectory, `${Date.now()}_users_migration_probe.ts`)
    const stubs = await kit.app.stubs.create()
    const stub = await stubs.build('make/migration/add_account_columns_to_users.stub', {
      source: fileURLToPath(new URL('../stubs', import.meta.url)),
    })
    const prepared = await stub.prepare({
      migration: {
        ...migrationTemplateData('users', 'integer'),
        path: migrationStubPath(kit.app.migrationsPath(), destination),
      },
    })
    await writeFile(destination, prepared.contents)
    const module = await import(pathToFileURL(destination).href)
    return module.default
  }

  test('SQLite older than 3.53 fails before any change with an upgrade hint on {client}')
    .with([{ client: 'better-sqlite3' }, { client: 'sqlite3' }])
    .run(async ({ assert }, { client: name }) => {
      const Migration = await loadMigration()
      const touched: string[] = []
      const client = {
        dialect: { name },
        rawQuery: async () => [{ version: '3.51.3' }],
        get schema() {
          touched.push('schema')
          return {}
        },
      }
      const migration = new Migration(client, 'probe.ts')
      await assert.rejects(() => migration.up(), /upgrade better-sqlite3 to 12\.10 or later/)
      assert.deepEqual(touched, [])
    })
})
