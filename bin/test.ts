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
  files: ['tests/**/*.spec.ts'],
  // Coverage instrumentation and MySQL integration schema rebuilds can exceed Japa's 2s default.
  timeout: process.env.NODE_V8_COVERAGE || process.env.DB_CLIENT === 'mysql2' ? 10_000 : undefined,
  plugins: [assert(), expectTypeOf()],
})

run()
