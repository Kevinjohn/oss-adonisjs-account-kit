import assert from 'node:assert/strict'
import { IgnitorFactory } from '@adonisjs/core/factories'

/**
 * Runs `node ace configure @kevinjohn/adonisjs-account-kit` on the exact Core and Assembler
 * floors, so the packed configure hook generates the package migrations into
 * `database/migrations`. It also edits `adonisrc.ts` and `start/`, which this fixture never
 * loads, and writes `config/account_kit.ts`, which the harness removes.
 */
const ignitor = new IgnitorFactory()
  .withCoreProviders()
  .withCoreConfig()
  .merge({ rcFileContents: { commands: [() => import('@adonisjs/core/commands')] } })
  .create(new URL('./', import.meta.url), { importer: (path: string) => import(path) })

await ignitor.ace().handle(['configure', '@kevinjohn/adonisjs-account-kit'])
assert.equal(process.exitCode ?? 0, 0, 'configure failed on the Core floor')
console.log('MINIMUM_STAGE configured')
