import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

const exampleRoot = fileURLToPath(new URL('../examples/api/', import.meta.url))

test('API example env template lists exactly the variables its env schema validates', async ({
  assert,
}) => {
  const template = await readFile(`${exampleRoot}.env.example`, 'utf8')
  const schema = await readFile(`${exampleRoot}start/env.ts`, 'utf8')
  const templateKeys = [...template.matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm)]
    .map(([, key]) => key)
    // Node reads TZ itself; the AdonisJS starters keep it out of the env schema.
    .filter((key) => key !== 'TZ')
  const schemaKeys = [...schema.matchAll(/^ {2}([A-Z][A-Z0-9_]*): Env\.schema\./gm)].map(
    ([, key]) => key
  )

  assert.sameMembers(templateKeys, schemaKeys)
})

test('API example README runs its suite with the host and limiter store the tests expect', async ({
  assert,
}) => {
  const readme = await readFile(`${exampleRoot}README.md`, 'utf8')
  // login_throttling.spec.ts reads limiter keys for 127.0.0.1 and clears the memory store.
  const runs = [...readme.matchAll(/`([^`]*\bpnpm test(?::session)?)`/g)].map(
    ([, command]) => command
  )
  const env = 'HOST=127.0.0.1 LIMITER_STORE=memory'
  assert.sameMembers(runs, [
    `${env} ACCOUNT_KIT_AUTH_STRATEGY=access_tokens pnpm test`,
    `${env} SESSION_DRIVER=memory pnpm test:session`,
  ])
})

test('API example README identifies the databases to preserve when moving off bundled admission', async ({
  assert,
}) => {
  const readme = await readFile(`${exampleRoot}README.md`, 'utf8')
  const upgrade = readme
    .split('### Updating from the bundled admission example\n')[1]
    ?.split('\n### ')[0]
  assert.include(upgrade ?? '', 'v0.10.0')
  assert.include(upgrade ?? '', 'tmp/db.sqlite3')
  assert.include(upgrade ?? '', 'DB_DATABASE')
})

test('example env templates are in the form generate:key writes back', async ({ assert }) => {
  // EnvEditor joins lines with "\n" and adds no final newline; a committed one shows as a diff
  // after the README setup.
  for (const example of ['api', 'hypermedia', 'inertia-react', 'inertia-vue']) {
    const template = await readFile(
      fileURLToPath(new URL(`../examples/${example}/.env.example`, import.meta.url)),
      'utf8'
    )
    assert.isFalse(template.endsWith('\n'), example)
  }
})
