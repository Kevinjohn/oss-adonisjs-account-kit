import { RuntimeException } from '@adonisjs/core/exceptions'
import {
  E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE,
  E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE,
} from '../errors.ts'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseEnv } from 'node:util'
import { envName } from './diagnostics.ts'
import { requireSafeSetupPath } from './safe_path.ts'

type TopLevelState = { kind: 'top_level' } | { kind: 'matched'; value: string }
type ScannerState =
  TopLevelState | { kind: 'in_multiline_quote'; quote: string; resume: TopLevelState }

const quotedAssignment = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(['"`])/

function requireSelectedValue(
  value: string | null,
  validate: (value: string) => boolean,
  expected: string
): string {
  if (value === null || !validate(value))
    throw new E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE(
      `Selected environment value must be ${expected}`
    )
  return value
}

/** Match AdonisJS EnvLoader precedence without changing global environment to select a profile. */
function listDotenvPaths(root: string, env: NodeJS.ProcessEnv): string[] {
  const base = resolve(root, env.ENV_PATH || '')
  const mode = env.NODE_ENV
  return [
    ...(mode ? [join(base, `.env.${mode}.local`)] : []),
    ...(!mode || !['test', 'testing'].includes(mode) ? [join(base, '.env.local')] : []),
    ...(mode ? [join(base, `.env.${mode}`)] : []),
    join(base, '.env'),
  ]
}

async function resolveEnvironmentValue(
  root: string,
  variable: string,
  env: NodeJS.ProcessEnv,
  validate: (value: string) => boolean,
  expected: string
): Promise<string | null> {
  if (!envName.test(variable) || variable.trim() !== variable) return null
  const escapedVariable = variable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const assignmentStart = new RegExp(`^\\s*(?:export\\s+)?${escapedVariable}\\b`)
  const assignmentValue = new RegExp(`^\\s*(?:export\\s+)?${escapedVariable}\\s*=`)
  if (Object.hasOwn(env, variable)) {
    const override = env[variable]
    return override === undefined ? null : requireSelectedValue(override, validate, expected)
  }
  for (const candidate of listDotenvPaths(root, env)) {
    const name = relative(root, candidate)
    const path = await requireSafeSetupPath(root, name)
    let stat
    try {
      stat = await lstat(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    if (!stat.isFile())
      throw new RuntimeException('Selected environment file must be a regular file')
    const stream = createReadStream(path)
    const lines = createInterface({ input: stream, crlfDelay: Infinity })
    let state: ScannerState = { kind: 'top_level' }
    try {
      for await (const line of lines) {
        const selected = assignmentStart.test(line)
        if (state.kind === 'in_multiline_quote') {
          if (selected)
            throw new E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE(
              'Selected environment assignment is inside a multiline value'
            )
          if (line.includes(state.quote)) state = state.resume
          continue
        }
        const quoted = quotedAssignment.exec(line)
        // Node's parseEnv closes the value at the next matching quote, even after a backslash.
        const close = quoted ? line.indexOf(quoted[1], quoted[0].length) : -1
        if (quoted && close === -1) {
          if (selected)
            throw new E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE(
              'Selected environment assignment opens a multiline value'
            )
          state = { kind: 'in_multiline_quote', quote: quoted[1], resume: state }
          continue
        }
        if (!selected) continue
        if (state.kind === 'matched' || !assignmentValue.test(line))
          throw new E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE(
            'Selected environment assignment is ambiguous'
          )
        const comment = line.indexOf('#', close + 1)
        const assignment = comment === -1 ? line : line.slice(0, comment)
        if (assignment.includes('$') || assignment.includes('`'))
          throw new E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE()
        let value: string | null
        try {
          value = parseEnv(assignment)[variable] ?? null
        } catch {
          throw new E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE(
            'Selected environment assignment is malformed'
          )
        }
        state = { kind: 'matched', value: requireSelectedValue(value, validate, expected) }
      }
    } finally {
      lines.close()
      stream.destroy()
    }
    const finished = state.kind === 'in_multiline_quote' ? state.resume : state
    if (finished.kind === 'matched') return finished.value
  }
  return null
}

/** Resolve one selected enum without loading an application's other environment values. */
export function resolveSelectedEnvironment(
  root: string,
  variable: string,
  env: NodeJS.ProcessEnv = {}
): Promise<string | null> {
  return resolveEnvironmentValue(
    root,
    variable,
    env,
    (value) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value),
    'a direct name'
  )
}

/** Resolve one selected scalar without loading an application's other environment values. */
export function resolveSelectedEnvironmentValue(
  root: string,
  variable: string,
  env: NodeJS.ProcessEnv = {}
): Promise<string | null> {
  return resolveEnvironmentValue(root, variable, env, () => true, 'a direct value')
}
