import { globSync } from 'node:fs'
import { resolve } from 'node:path'
import { assert } from '@japa/assert'
import { expectTypeOf } from '@japa/expect-type'
import { configure, processCLIArgs, run } from '@japa/runner'
import { findUnmatchedFileFilters } from './helpers/test_files_filter.ts'

const cliArgs = process.argv.splice(2)
const unmatched = findUnmatchedFileFilters(
  cliArgs,
  globSync('tests/**/*.spec.ts').map((file) => resolve(file))
)
if (unmatched.length > 0) {
  console.error(
    `No test file matched --files filter(s): ${unmatched.join(', ')}. Check the filename under tests/.`
  )
  process.exit(1)
}

processCLIArgs(cliArgs)

configure({
  filters: {
    tags:
      process.env.DB_CLIENT === 'pg'
        ? ['!@sqlite', '!@mysql']
        : process.env.DB_CLIENT === 'mysql2'
          ? ['!@sqlite', '!@pg', '!@not-mysql']
          : ['!@pg', '!@mysql', '!@row-locks'],
  },
  files: ['tests/**/*.spec.ts'],
  // Coverage instrumentation and MySQL integration schema rebuilds can exceed Japa's 2s default.
  timeout: process.env.NODE_V8_COVERAGE || process.env.DB_CLIENT === 'mysql2' ? 10_000 : undefined,
  plugins: [assert(), expectTypeOf()],
  teardown: [
    (runner) => {
      const { passed, failed, regression, skipped, todo } = runner.getSummary().aggregates
      const executed = passed + failed + regression
      if (executed === 0) {
        console.error('No tests executed: check the --files, --tests and --groups filters')
        process.exitCode = 1
      }
      if (skipped > 0 || todo > 0) {
        console.error(`Unexpected test results: ${skipped} skipped, ${todo} todo`)
        process.exitCode = 1
      }
    },
  ],
})

run()
