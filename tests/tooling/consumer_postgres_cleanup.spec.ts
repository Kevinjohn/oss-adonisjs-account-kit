import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const scenarios = ['success', 'connect', 'query', 'end', 'query+end', 'connect+end']

// Every child owns a real referenced timer: missing shutdown prevents natural exit.
// The deadline only bounds a broken implementation; no timer stages test behavior.
async function runChild(script: string, temporary: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import=@poppinss/ts-exec', '--input-type=module', '-e', script, '--', '--database=pg'],
      {
        cwd: repoRoot,
        // The consumer settings create their run directory under TMPDIR; keep it in the test's.
        env: {
          ...process.env,
          TMPDIR: temporary,
          CONSUMER_PG_EXTERNAL: '1',
          DB_DATABASE: 'server_database',
        },
        stdio: 'pipe',
      }
    )
    let output = ''
    child.stdout.on('data', (data) => (output += data))
    child.stderr.on('data', (data) => (output += data))
    const deadline = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`PostgreSQL child did not settle: ${output}`))
    }, 10_000)
    child.once('error', (error) => {
      clearTimeout(deadline)
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(deadline)
      if (code !== 0) reject(new Error(`Child failed (${code}, ${signal}): ${output}`))
      else resolve(output)
    })
  })
}

/** A stand-in `pg` whose clients record their queries and fail where the scenario says. */
async function stubPostgres(root: string) {
  await mkdir(join(root, 'node_modules/pg'), { recursive: true })
  await writeFile(join(root, 'package.json'), '{}')
  await writeFile(
    join(root, 'node_modules/pg/index.js'),
    `exports.Client = class {
      constructor(options) { globalThis.options.push(options.database) }
      async connect() {
        globalThis.events.push('connect')
        this.live = setInterval(() => {}, 1000)
        console.log('LIVE', this.live.hasRef())
        if (globalThis.scenario.includes('connect')) throw globalThis.operationError
      }
      async query(sql) {
        globalThis.events.push(sql)
        if (globalThis.scenario.includes('query')) throw globalThis.operationError
        if (globalThis.scenario.includes('create') && sql.startsWith('CREATE')) throw globalThis.createError
        if (globalThis.scenario.includes('drop') && sql.startsWith('DROP')) throw globalThis.dropError
        const versionNumber = globalThis.scenario.includes('version') ? '170002' : '160015'
        return { rowCount: 0, rows: [{ server_version: '16.fake', server_version_num: versionNumber }] }
      }
      async end() {
        globalThis.events.push('end')
        clearInterval(this.live)
        console.log('CLOSED', this.live._destroyed)
        if (globalThis.scenario.includes('end')) throw globalThis.endError
        // The first client to close is the one that created the run database.
        globalThis.closed = (globalThis.closed ?? 0) + 1
        if (globalThis.scenario.includes('close') && globalThis.closed === 1) throw globalThis.endError
      }
    }`
  )
}

const prelude = (scenario: string) => `
  import assert from 'node:assert/strict'
  globalThis.scenario = ${JSON.stringify(scenario)}
  globalThis.operationError = new Error('operation sentinel')
  globalThis.endError = new Error('end sentinel')
  globalThis.createError = new Error('create sentinel')
  globalThis.dropError = new Error('drop sentinel')
  globalThis.events = []
  globalThis.options = []
`

test.group('Consumer PostgreSQL cleanup', () => {
  for (const scenario of scenarios) {
    test(`postgresVersion: ${scenario} preserves failures and releases its live handle`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'consumer-postgres-cleanup-'))
      try {
        await stubPostgres(root)
        const modulePath = new URL(
          '../../bin/helpers/consumer/consumer_archive.ts',
          import.meta.url
        ).href
        const output = await runChild(
          `${prelude(scenario)}
          const { postgresVersion } = await import(${JSON.stringify(modulePath)})
          let result, failure
          try { result = await postgresVersion(${JSON.stringify(root)}, 'run_database') } catch (error) { failure = error }
          const operationFailed = scenario.includes('connect') || scenario.includes('query')
          if (operationFailed && scenario.includes('end')) {
            assert(failure instanceof AggregateError)
            assert.equal(failure.errors.length, 2)
            assert.equal(failure.errors[0], operationError)
            assert.equal(failure.errors[1], endError)
          } else if (operationFailed) assert.equal(failure, operationError)
          else if (scenario === 'end') assert.equal(failure, endError)
          else {
            assert.equal(failure, undefined)
            assert.equal(result, 'PostgreSQL 16.fake')
          }
          const queries = scenario.includes('connect') ? [] : ['SHOW server_version']
          assert.deepEqual(events, ['connect', ...queries, 'end'])
          assert.deepEqual(options, ['run_database'])
          console.log('SETTLED')
        `,
          root
        )
        assert.match(output, /LIVE true/)
        assert.match(output, /CLOSED true/)
        assert.match(output, /SETTLED/)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }).timeout(15_000)
  }

  const runDatabaseScenarios = [
    'success',
    'operation',
    'version',
    'create',
    'close',
    'drop',
    'operation+drop',
  ]
  for (const scenario of runDatabaseScenarios) {
    test(`withRunDatabase: ${scenario} drops what it created and preserves failures`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'consumer-postgres-run-database-'))
      try {
        await stubPostgres(root)
        const modulePath = new URL('../../bin/helpers/consumer/postgres.ts', import.meta.url).href
        const output = await runChild(
          `${prelude(scenario)}
          const { withRunDatabase } = await import(${JSON.stringify(modulePath)})
          let runDatabase, result, failure
          try {
            result = await withRunDatabase(${JSON.stringify(root)}, async (name) => {
              runDatabase = name
              events.push('operation')
              if (scenario.includes('operation')) throw operationError
              return 'operation result'
            })
          } catch (error) { failure = error }
          const check = ['connect', 'SHOW server_version_num']
          if (scenario === 'version' || scenario === 'create') {
            // Nothing was created, so nothing is dropped and the operation never runs.
            assert.equal(runDatabase, undefined)
            assert.deepEqual(options, ['server_database'])
            if (scenario === 'version') {
              assert.match(failure.message, /require PostgreSQL 16; the server reports 170002/)
              assert.deepEqual(events, [...check, 'end'])
            } else {
              assert.equal(failure, createError)
              assert.equal(events.length, 4)
              assert.match(events[2], /^CREATE DATABASE account_kit_consumer_[0-9a-f]{16}$/)
            }
          } else {
            const created = events[2].replace('CREATE DATABASE ', '')
            assert.match(created, /^account_kit_consumer_[0-9a-f]{16}$/)
            const drop = ['connect', 'DROP DATABASE IF EXISTS ' + created + ' WITH (FORCE)', 'end']
            assert.deepEqual(events, [
              ...check, 'CREATE DATABASE ' + created, 'end',
              ...(scenario === 'close' ? [] : ['operation']),
              ...drop,
            ])
            assert.deepEqual(options, ['server_database', 'server_database'])
            if (scenario === 'close') assert.equal(failure, endError)
            else if (scenario === 'operation') assert.equal(failure, operationError)
            else if (scenario.includes('drop')) {
              assert(failure instanceof AggregateError)
              assert.equal(failure.message, 'Could not drop consumer database ' + created)
              assert.deepEqual(
                failure.errors,
                scenario === 'drop' ? [dropError] : [operationError, dropError]
              )
            } else {
              assert.equal(failure, undefined)
              assert.equal(result, 'operation result')
            }
          }
          console.log('SETTLED')
        `,
          root
        )
        assert.match(output, /SETTLED/)
        assert.equal(output.match(/LIVE true/g)?.length, output.match(/CLOSED true/g)?.length)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }).timeout(15_000)
  }
})

test('managed PostgreSQL ignores exported DB settings except the cluster port', async () => {
  const { postgresSettings } = await import('../../bin/helpers/consumer/settings.ts')
  const names = [
    'CONSUMER_PG_EXTERNAL',
    'DB_HOST',
    'DB_PORT',
    'DB_USER',
    'DB_PASSWORD',
    'DB_DATABASE',
  ]
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  try {
    Object.assign(process.env, {
      DB_HOST: 'remote.example.test',
      DB_PORT: '55999',
      DB_USER: 'remote_user',
      DB_PASSWORD: 'remote_password',
      DB_DATABASE: 'remote_database',
    })
    delete process.env.CONSUMER_PG_EXTERNAL
    assert.deepEqual(postgresSettings(), {
      host: '127.0.0.1',
      port: '55999',
      user: 'account_kit',
      password: '',
      database: 'package_test',
    })
    process.env.CONSUMER_PG_EXTERNAL = '1'
    assert.deepEqual(postgresSettings(), {
      host: 'remote.example.test',
      port: '55999',
      user: 'remote_user',
      password: 'remote_password',
      database: 'remote_database',
    })
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
})
