import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const consumerHarness = join(repoRoot, 'bin/test_consumer.ts')

/** Runs the harness with arguments that must fail before it builds or installs anything. */
async function rejectedBeforeSetup(args: string[], message: string, assert: Assert) {
  const directory = await mkdtemp(join(tmpdir(), 'consumer-rejected-arguments-'))
  try {
    const evidencePath = join(directory, 'evidence.json')
    const result = spawnSync(
      process.execPath,
      ['--import=@poppinss/ts-exec', consumerHarness, ...args],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, TMPDIR: directory, CONSUMER_EVIDENCE_PATH: evidencePath },
      }
    )

    assert.notEqual(result.status, 0)
    assert.include(result.stderr, message)
    const evidence = JSON.parse(await readFile(evidencePath, 'utf8'))
    assert.equal(evidence.status, 'failed')
    assert.deepEqual(evidence.commands, [])
    assert.deepEqual(evidence.runs, [])
    assert.notProperty(evidence, 'candidateSha256')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('rejects profiles and databases outside the supported matrix with a usage error', async ({
  assert,
}) => {
  const usage = 'Use --profile=floor|latest|all --database=sqlite|pg|all'
  for (const args of [
    ['--profile=minimum'],
    ['--profile='],
    ['--database=postgres'],
    ['--database=mysql', '--profile=latest'],
  ]) {
    await rejectedBeforeSetup(args, usage, assert)
  }
})

test('rejects unknown, malformed and repeated arguments before setup', async ({ assert }) => {
  await rejectedBeforeSetup(
    ['--database', 'sqlite', '--profile=floor'],
    'Unknown or malformed argument: --database',
    assert
  )
  await rejectedBeforeSetup(
    ['--profile=floor', '--profile=latest'],
    'Repeated argument: --profile',
    assert
  )
  await rejectedBeforeSetup(['--compatibility=minimum'], 'Unknown or malformed argument', assert)
  await rejectedBeforeSetup(['--prepare-only=yes'], 'Unknown or malformed argument', assert)
  // pnpm's standalone separator is accepted; the next argument is then validated as usual.
  await rejectedBeforeSetup(['--', '--mode=unknown'], 'Unknown mode: unknown', assert)
})

test('keeps service-only and variant runs on the latest profile', async ({ assert }) => {
  for (const profile of ['floor', 'all']) {
    await rejectedBeforeSetup(
      ['--mode=service-only', `--profile=${profile}`],
      '--mode=service-only requires --profile=latest',
      assert
    )
    await rejectedBeforeSetup(
      ['--user-id-type=uuid', `--profile=${profile}`],
      'Other users tables and ID types require --profile=latest in fresh mode',
      assert
    )
  }
  await rejectedBeforeSetup(['--mode=minimum'], 'Unknown mode: minimum', assert)
  // The prepared app is kept, but a PostgreSQL run database would be dropped under it.
  for (const args of [['--profile=latest'], ['--profile=latest', '--database=pg']]) {
    await rejectedBeforeSetup(
      [...args, '--prepare-only'],
      '--prepare-only supports --profile=latest --database=sqlite in fresh mode only',
      assert
    )
  }
})

test('fresh consumer copies exclude local databases, secrets and installed artifacts', async ({
  assert,
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'account-kit-fixture-copy-'))
  const source = join(directory, 'source')
  const destination = join(directory, 'consumer')
  const localFiles = [
    'tmp/db.sqlite3',
    'node_modules/local-package/index.js',
    'build/server.js',
    'vendor/local-package.tgz',
    '.adonisjs/client/registry.ts',
    '.env',
    '.env.local',
  ]
  try {
    for (const filename of localFiles) {
      const path = join(source, filename)
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path, 'local fixture state')
    }
    await mkdir(join(source, 'app/tmp'), { recursive: true })
    await writeFile(join(source, 'app/tmp/owned.ts'), 'application source')
    await writeFile(join(source, '.env.example'), 'NODE_ENV=development')
    await writeFile(join(source, 'package.json'), '{"private":true}')

    const copyModule = new URL('../bin/helpers/consumer/fixture.ts', import.meta.url).href
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { copyFixture } from ${JSON.stringify(copyModule)}; await copyFixture(process.argv[1], process.argv[2])`,
        source,
        destination,
      ],
      { encoding: 'utf8' }
    )
    assert.equal(result.status, 0, result.stderr)
    for (const filename of localFiles) {
      assert.isFalse(existsSync(join(destination, filename)), `${filename} must remain local`)
      assert.equal(await readFile(join(source, filename), 'utf8'), 'local fixture state')
    }
    assert.equal(
      await readFile(join(destination, 'app/tmp/owned.ts'), 'utf8'),
      'application source'
    )
    assert.equal(await readFile(join(destination, '.env.example'), 'utf8'), 'NODE_ENV=development')
    assert.equal(await readFile(join(destination, 'package.json'), 'utf8'), '{"private":true}')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a consumer install resolves from its ranges, not the copied fixture lockfile', async ({
  assert,
}) => {
  const { prepareManifest } = await import('../bin/helpers/consumer/consumer_archive.ts')
  const directory = await mkdtemp(join(tmpdir(), 'consumer-manifest-'))
  try {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ dependencies: { '@adonisjs/core': '7.0.0' }, devDependencies: {} })
    )
    await writeFile(join(directory, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
    await prepareManifest(directory, '/candidate/account-kit.tgz', 'latest')
    assert.isFalse(existsSync(join(directory, 'pnpm-lock.yaml')))
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies['@adonisjs/core'], '^7.0.0')
    assert.equal(
      manifest.dependencies['@kevinjohn/adonisjs-account-kit'],
      'file:/candidate/account-kit.tgz'
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('the packed export contract must match this revision and name existing files', async ({
  assert,
}) => {
  const { assertExportContract } = await import('../bin/helpers/consumer/consumer_archive.ts')
  const directory = await mkdtemp(join(tmpdir(), 'consumer-exports-'))
  const expected = {
    main: 'build/index.js',
    exports: {
      '.': './build/index.js',
      './adapters/prisma': './build/src/adapters/prisma.js',
      './commands': { types: './build/commands.d.ts', default: './build/commands/main.js' },
    },
  }
  const install = async (manifest: object, files: string[]) => {
    await rm(directory, { recursive: true, force: true })
    for (const file of files) {
      await mkdir(join(directory, file, '..'), { recursive: true })
      await writeFile(join(directory, file), '')
    }
    await writeFile(join(directory, 'package.json'), JSON.stringify(manifest))
  }
  const files = [
    'build/index.js',
    'build/src/adapters/prisma.js',
    'build/commands.d.ts',
    'build/commands/main.js',
  ]
  try {
    await install(expected, files)
    await assertExportContract(directory, expected)

    const withoutPrisma: Record<string, unknown> = { ...expected.exports }
    delete withoutPrisma['./adapters/prisma']
    await install({ ...expected, exports: withoutPrisma }, files)
    await assert.rejects(
      () => assertExportContract(directory, expected),
      /differ from this revision's package.json/
    )

    await install(
      expected,
      files.filter((file) => file !== 'build/commands.d.ts')
    )
    await assert.rejects(
      () => assertExportContract(directory, expected),
      /missing \.\/build\/commands\.d\.ts/
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('the floor profile pins every required declared peer floor and installs it', async ({
  assert,
}) => {
  const { checkPeerFloors, peerFloors } =
    await import('../bin/helpers/consumer/consumer_archive.ts')
  const manifest = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'))
  checkPeerFloors(manifest, peerFloors)

  assert.throws(
    () => checkPeerFloors(manifest, { ...peerFloors, '@vinejs/vine': '4.5.0' }),
    /installed @vinejs\/vine 4.5.0, not 4.4.0/
  )
  const raised = { ...manifest.peerDependencies, '@adonisjs/auth': '^10.1.0' }
  assert.throws(
    () => checkPeerFloors({ ...manifest, peerDependencies: raised }, peerFloors),
    /pins @adonisjs\/auth at 10.0.0; the package declares \^10.1.0/
  )
  const added = { ...manifest.peerDependencies, '@adonisjs/bouncer': '^4.0.0' }
  assert.throws(
    () => checkPeerFloors({ ...manifest, peerDependencies: added }, peerFloors),
    /pins @adonisjs\/bouncer at undefined/
  )
})
