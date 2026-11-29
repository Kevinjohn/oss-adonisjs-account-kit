import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import * as errors from '../src/errors.ts'
import { planManagedRoutes, type ManagedCapability } from '../src/http/routes.ts'

function isErrorClass(value: unknown): value is typeof errors.E_ACCOUNT_KIT {
  return (
    typeof value === 'function' &&
    (value === errors.E_ACCOUNT_KIT ||
      value.prototype instanceof errors.E_ACCOUNT_KIT ||
      'code' in value)
  )
}

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

test('the error reference lists only exported errors, with their codes and statuses', async ({
  assert,
}) => {
  const reference = await read('docs/reference/errors.md')
  const documented = [...reference.matchAll(/^\| `(E_[A-Z0-9_]+)`\s+\|/gm)].map(([, name]) => name)
  const exported: string[] = []
  const missing: string[] = []
  for (const [name, value] of Object.entries(errors)) {
    if (!isErrorClass(value)) continue
    exported.push(name)
    const row = `| \`${name}\``
    const line = reference.split('\n').find((candidate) => candidate.startsWith(`${row} `))
    if (
      !line ||
      !line.includes(`| \`${value.code}\``) ||
      !new RegExp(`\\|\\s+${value.status}\\s+\\|`).test(line)
    )
      missing.push(`${name} ${value.code} ${value.status}`)
  }
  assert.deepEqual(missing, [])
  assert.sameMembers(documented, exported)
})

test('committed-failure errors tell the reader to report the committed outcome', async ({
  assert,
}) => {
  const reference = await read('docs/reference/errors.md')
  for (const name of ['E_ACCOUNT_KIT_POST_COMMIT', 'E_ACCOUNT_KIT_DELIVERY']) {
    const line = reference.split('\n').find((candidate) => candidate.startsWith(`| \`${name}\` `))
    assert.match(line ?? '', /report its committed outcome/i, name)
  }
})

test('the endpoint reference lists every managed route', async ({ assert }) => {
  // Prettier pads table cells, so compare rows with single spaces.
  const source = await read('docs/reference/endpoints.md')
  const reference = source.replace(/ {2,}/g, ' ')
  const enabled: ManagedCapability[] = [
    'authentication',
    'registration',
    'passwordReset',
    'magicLinkLogin',
    'emailVerification',
    'emailPasswordManagement',
    'invitations',
    'socialAuthentication',
    'sessionManagement',
    'dataExport',
    'accountDeletion',
  ]
  const routes = planManagedRoutes({ prefix: '/prefix', strategy: 'session', enabled })
  const missing = routes
    .map(
      (route) =>
        `| \`${route.method}\` | \`${route.path.slice('/prefix'.length)}\` | \`${route.name}\` | ${route.access} |`
    )
    .filter((row) => !reference.includes(row))
  assert.isAbove(routes.length, 0)
  assert.deepEqual(missing, [])
})

test('every documented error code starts with E_, unlike a validation rule', async ({ assert }) => {
  const managed = await read('docs/guide/managed-http.md')
  const block = managed
    .split('resources/lang/<locale>/errors.json')[1]
    ?.match(/```json\n([\s\S]*?)```/)
  const codes = [
    ...Object.values(errors)
      .filter(isErrorClass)
      .map((value) => value.code),
    ...Object.keys(JSON.parse(block![1])),
  ]
  assert.isAbove(codes.length, 0)
  assert.deepEqual(
    codes.filter((code) => !code.startsWith('E_')),
    []
  )
})
