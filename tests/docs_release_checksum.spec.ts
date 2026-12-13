import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { repoRoot } from './helpers/tracked_markdown.ts'

// SECURITY.md tells users to check the archive against the SHA-256 in the release notes, so the
// documented workflow must publish the notes produced by the checked release gate.
test('the documented release workflow publishes the generated checksum notes', async ({
  assert,
}) => {
  const [guide, workflow, manifest] = await Promise.all([
    readFile(join(repoRoot, 'docs/maintainers/releasing.md'), 'utf8'),
    readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'),
    readFile(join(repoRoot, 'package.json'), 'utf8'),
  ])
  assert.include(guide, 'bin/release_check.sh')
  assert.equal(JSON.parse(manifest).scripts.release, 'bash bin/release_check.sh')
  assert.match(workflow, /^ {8}run: bash bin\/release_check\.sh\s*$/m)
  assert.match(workflow, /^ {10}notes=tmp\/release\/notes\.md$/m)
  const commands = [...workflow.matchAll(/^ {10}(gh release create [^\n]+)/gm)].map(
    ([, command]) => command
  )
  assert.isAbove(commands.length, 0)
  for (const command of commands) assert.include(command, '--notes-file "$notes"')
})
