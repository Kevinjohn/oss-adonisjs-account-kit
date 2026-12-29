import { test } from '@japa/runner'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adaptGeneratedUserSchema } from '../../bin/helpers/consumer/consumer_app.ts'

test.group('consumer user schema', () => {
  test('replaces a generated schema import and accepts an already adapted model', async ({
    assert,
  }) => {
    const root = await mkdtemp(join(tmpdir(), 'account-kit-consumer-schema-'))
    try {
      await mkdir(join(root, 'database'))
      await mkdir(join(root, 'app/models'), { recursive: true })
      await writeFile(
        join(root, 'database/schema.ts'),
        "export class AccountsSchema extends BaseModel {\nstatic $columns = ['email', 'fullName', 'id'] as const\n}\n"
      )
      const model = join(root, 'app/models/user.ts')
      await writeFile(model, "import { UsersSchema as UserSchema } from '#database/schema'\n")
      await adaptGeneratedUserSchema(root)
      assert.equal(
        await readFile(model, 'utf8'),
        "import { AccountsSchema as UserSchema } from '#database/schema'\n"
      )
      await adaptGeneratedUserSchema(root)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
