import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from '@japa/runner'
import { migrationContent, requireMigrationTemplatePath } from '../src/setup/migration_source.ts'
import { buildMigrationTemplateData } from '../src/setup/migration_definitions.ts'

test.group('setup migration templates', () => {
  test('renders a template with the selected users table and id columns', async ({ assert }) => {
    const content = await migrationContent(
      await requireMigrationTemplatePath('create_password_reset_tokens'),
      buildMigrationTemplateData('members')
    )
    assert.notInclude(content, '{{{')
    assert.notInclude(content, 'exports(')
    assert.include(content, 'members')
  })

  test('initializes stubs lazily per plan, retries failed initialization and preserves the running app', async () => {
    const child = fileURLToPath(
      new URL('./helpers/setup_migration_source_child.ts', import.meta.url)
    )
    await promisify(execFile)(process.execPath, ['--import=@poppinss/ts-exec', child])
  }).timeout(10_000)

  test('names the missing template instead of leaking a file system error', async ({ assert }) => {
    await assert.rejects(
      () => requireMigrationTemplatePath('does_not_exist'),
      /Account Kit migration template does_not_exist is missing/
    )
  })
})
