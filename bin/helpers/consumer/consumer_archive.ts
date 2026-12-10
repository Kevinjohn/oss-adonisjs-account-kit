import { createRequire } from 'node:module'
import { access, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { run } from './harness.ts'
import { withPostgresClient } from './postgres.ts'
import { type ConsumerCell, type Profile, repoRoot } from './settings.ts'

function setCompatibilityVersions(
  manifest: {
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  },
  profile: Profile
) {
  const versions =
    profile === 'floor'
      ? {
          '@adonisjs/core': '7.0.0',
          '@adonisjs/assembler': '8.0.0',
          '@adonisjs/lucid': '22.4.2',
          '@adonisjs/limiter': '3.0.0',
          'luxon': '3.0.0',
        }
      : {
          '@adonisjs/core': '^7.0.0',
          '@adonisjs/assembler': '^8.0.0',
          '@adonisjs/lucid': '^22.4.2',
          '@adonisjs/limiter': '^3.0.0',
          'luxon': '^3.0.0',
        }
  const { '@adonisjs/assembler': assembler, ...runtimeVersions } = versions
  Object.assign(manifest.dependencies, runtimeVersions)
  manifest.devDependencies['@adonisjs/assembler'] = assembler
  manifest.dependencies.pg = '^8.23.1'
}

/**
 * Points the consumer at the archive and the profile's versions. The copied fixture lockfile is
 * removed so the install resolves the newest versions the ranges allow, not the locked ones.
 */
export async function prepareManifest(appRoot: string, archive: string, profile: Profile) {
  const manifestPath = join(appRoot, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.dependencies['@kevinjohn/adonisjs-account-kit'] = `file:${resolve(archive)}`
  setCompatibilityVersions(manifest, profile)
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  await rm(join(appRoot, 'pnpm-lock.yaml'), { force: true })
}

type ExportTarget = string | { [condition: string]: ExportTarget }

/**
 * Fails unless the installed manifest declares exactly this revision's `main` and `exports`, and
 * the archive contains every file they name. The consumers only load what the installed manifest
 * lists, so an archive that dropped an export would otherwise pass.
 */
export async function assertExportContract(
  installedRoot: string,
  expected: { main: string; exports: Record<string, ExportTarget> }
) {
  const installed = JSON.parse(await readFile(join(installedRoot, 'package.json'), 'utf8'))
  const contract = (manifest: typeof expected) =>
    JSON.stringify({ main: manifest.main, exports: manifest.exports })
  if (contract(installed) !== contract(expected)) {
    throw new Error(
      `The installed package's main and exports differ from this revision's package.json: ${contract(installed)}`
    )
  }
  const targets = (target: ExportTarget): string[] =>
    typeof target === 'string' ? [target] : Object.values(target).flatMap(targets)
  for (const file of [expected.main, ...Object.values(expected.exports).flatMap(targets)]) {
    await access(join(installedRoot, file)).catch((error) => {
      throw new Error(`The packed archive is missing ${file}`, { cause: error })
    })
  }
}

export async function installArchive(appRoot: string, archive: string, cell: ConsumerCell) {
  await prepareManifest(appRoot, archive, cell.profile)
  run('pnpm', ['install', '--no-frozen-lockfile'], appRoot)

  const installed = join(appRoot, 'node_modules/@kevinjohn/adonisjs-account-kit')
  const installedPath = await realpath(installed)
  const appNodeModules = await realpath(join(appRoot, 'node_modules'))
  if (!installedPath.startsWith(`${appNodeModules}/`)) {
    throw new Error(`Package resolved outside the temporary consumer: ${installedPath}`)
  }
  if (installedPath.startsWith(`${repoRoot}/`)) {
    throw new Error(`Package resolved to repository source: ${installedPath}`)
  }
  const packageMetadata = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
  if (packageMetadata.name !== '@kevinjohn/adonisjs-account-kit') {
    throw new Error(`Unexpected installed package name: ${packageMetadata.name}`)
  }
  await assertExportContract(
    installed,
    JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'))
  )
  const dependencyVersions: Record<string, string> = {}
  for (const name of [
    '@adonisjs/core',
    '@adonisjs/assembler',
    '@adonisjs/lucid',
    '@adonisjs/limiter',
    'luxon',
    'pg',
    'better-sqlite3',
  ]) {
    const metadata = JSON.parse(
      await readFile(join(appRoot, 'node_modules', name, 'package.json'), 'utf8')
    )
    dependencyVersions[name] = metadata.version
  }
  const require = createRequire(join(appRoot, 'package.json'))
  const Database = require('better-sqlite3')
  const sqlite = new Database(':memory:')
  const sqliteVersion = sqlite.prepare('select sqlite_version() as version').get().version
  sqlite.close()

  let databaseVersion = `SQLite ${sqliteVersion}`
  if (cell.runDatabase) {
    databaseVersion = await postgresVersion(appRoot, cell.runDatabase)
  }
  return { installedPath, version: packageMetadata.version, dependencyVersions, databaseVersion }
}

/** Read the installed consumer server version while owning its client lifetime. */
export async function postgresVersion(appRoot: string, runDatabase: string): Promise<string> {
  return withPostgresClient(appRoot, runDatabase, async (client) => {
    const result = await client.query('SHOW server_version')
    return `PostgreSQL ${result.rows[0].server_version}`
  })
}
