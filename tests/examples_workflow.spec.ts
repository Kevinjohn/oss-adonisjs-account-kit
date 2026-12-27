import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { repoRoot } from './helpers/tracked_markdown.ts'

test('the examples workflow runs only on schedule, by dispatch or by workflow call', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/examples.yml'), 'utf8')
  const triggers = workflow.match(/^on:\n((?:[ \t]+.*\n|\n)+)/m)?.[1] ?? ''
  const events = [...triggers.matchAll(/^ {2}(\w+):/gm)].map(([, event]) => event)

  assert.sameMembers(events, ['schedule', 'workflow_dispatch', 'workflow_call'])
  assert.match(triggers, /^ {4}- cron: .+/m)
})

test('the examples workflow runs each app’s lint script with no warnings allowed', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/examples.yml'), 'utf8')
  assert.match(workflow, /^ +cd "\$directory"\n +pnpm lint --max-warnings 0$/m)
})

test('the examples workflow exercises both API authentication strategies', async ({ assert }) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/examples.yml'), 'utf8')
  const api =
    workflow.match(/if \[\[ "\$directory" == "examples\/api" \]\]; then([\s\S]*?)else/)?.[1] ?? ''
  assert.include(api, 'ACCOUNT_KIT_AUTH_STRATEGY=access_tokens pnpm test')
  assert.include(api, 'ACCOUNT_KIT_AUTH_STRATEGY=session SESSION_DRIVER=memory pnpm test')
})
