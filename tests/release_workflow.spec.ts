import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from '@japa/runner'
import { repoRoot } from './helpers/tracked_markdown.ts'

/** Each job's block under `jobs:`, keyed by name, with its `needs` list. */
function jobs(workflow: string): Map<string, { block: string; needs: string[] }> {
  const result = new Map<string, { block: string; needs: string[] }>()
  const body = workflow.slice(workflow.indexOf('\njobs:\n'))
  for (const [, name, block] of body.matchAll(/^ {2}([\w-]+):\n((?: {4}.*\n|\s*\n)*)/gm)) {
    const needs = block.match(/^ {4}needs: (.+)$/m)?.[1] ?? ''
    result.set(name, {
      block,
      needs: needs
        .replace(/[[\]]/g, '')
        .split(',')
        .map((need) => need.trim())
        .filter(Boolean),
    })
  }
  return result
}

test('packaging waits for successful CI and publication waits for packaging', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8')
  const all = jobs(workflow)
  assert.sameMembers([...all.keys()], ['ci', 'readiness', 'package', 'release'])
  assert.deepEqual(all.get('ci')?.needs, [])
  assert.deepEqual(all.get('readiness')?.needs, ['ci'])
  assert.deepEqual(all.get('package')?.needs, ['ci', 'readiness'])
  assert.deepEqual(all.get('release')?.needs, ['package', 'readiness'])
  for (const [, job] of all) assert.notMatch(job.block, /^ {4}if:/m)
  assert.match(
    all.get('ci')?.block ?? '',
    /^ {4}permissions:\n {6}actions: read\n {6}contents: read$/m
  )
  const readiness = all.get('readiness')?.block ?? ''
  assert.include(readiness, 'release-gate.yml@9af9a6767fbbe83b8fb3e4f762be3a4c37bcc1f7')
  assert.include(readiness, 'readiness_run: ${{ inputs.readiness_run }}')
  assert.notInclude(readiness, 'RELEASE_EVIDENCE_READ')
  assert.notInclude(readiness, 'readiness_token')
  assert.match(workflow, /^ {6}readiness_run:\n[\s\S]*?^ {8}required: true$/m)
})

test('the CI gate accepts only a push or manual run with both database jobs passing on the release SHA', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8')
  const ci = jobs(workflow).get('ci')?.block ?? ''
  const script = ci.split(/^ {8}run: \|\n/m)[1]?.replace(/^ {10}/gm, '')
  assert.isNotEmpty(script)

  const sha = 'a'.repeat(40)
  const runs = JSON.stringify([{ databaseId: 42, headSha: sha, event: 'push' }])
  const passingJobs = ['checks (better-sqlite3)', 'checks (pg)'].map((name) => ({
    name,
    status: 'completed',
    conclusion: 'success',
  }))
  const skippedJobs = JSON.stringify({
    jobs: [
      passingJobs[0],
      { ...passingJobs[1], conclusion: 'skipped' },
      { name: 'checks-gate', status: 'completed', conclusion: 'success' },
    ],
  })
  const gh = `gh() {
    case "$*" in
      "run list --repo demo/account-kit --workflow checks.yml --branch main --commit ${sha} --limit 1 --json databaseId,headSha,event")
        printf '%s\\n' "$RUNS" ;;
      "run watch 42 --repo demo/account-kit --interval 30 --exit-status")
        echo watch
        return "$WATCH_STATUS" ;;
      "api repos/demo/account-kit/actions/runs/42/jobs?filter=latest&per_page=100")
        printf '%s\\n' "$JOBS"
        return "$API_STATUS" ;;
      *) echo "Unexpected gh call: $*" >&2; return 99 ;;
    esac
  }`
  for (const [name, overrides, status, output] of [
    ['matching run', {}, 0, 'watch\ntrue'],
    ['matching manual run', { RUNS: runs.replace('push', 'workflow_dispatch') }, 0, 'watch\ntrue'],
    ['wrong SHA', { RUNS: runs.replace(sha, 'b'.repeat(40)) }, 1, 'No eligible checks.yml run'],
    [
      'wrong event',
      { RUNS: runs.replace('push', 'pull_request') },
      1,
      'No eligible checks.yml run',
    ],
    ['missing run', { RUNS: '[]' }, 1, 'No eligible checks.yml run'],
    ['invalid run ID', { RUNS: runs.replace('42', '"42"') }, 1, 'No eligible checks.yml run'],
    ['other branch', { GITHUB_REF: 'refs/heads/topic' }, 1, 'release runs on main only'],
    ['failed watch', { WATCH_STATUS: '23' }, 23, 'watch'],
    ['skipped job', { JOBS: skippedJobs }, 1, 'watch\nfalse'],
    ['API error', { API_STATUS: '24' }, 24, 'watch\ntrue'],
  ] as const) {
    const result = spawnSync('bash', ['-c', `${gh}\n${script}`], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_REPOSITORY: 'demo/account-kit',
        GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: sha,
        RUNS: runs,
        JOBS: JSON.stringify({ jobs: passingJobs }),
        WATCH_STATUS: '0',
        API_STATUS: '0',
        ...overrides,
      },
    })
    assert.equal(result.status, status, `${name}: ${result.stderr}`)
    assert.include(result.stdout, output, name)
  }
})

// Install and build scripts run dependency code; none of it may hold a token that can create
// releases or push tags.
test('only the job that creates the release can write, and it runs no repository code', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8')
  assert.match(workflow, /^permissions:\n {2}contents: read$/m)
  const writers = [...jobs(workflow)].filter(([, job]) =>
    /^ {4}permissions: write-all$|^ {4}permissions:\n(?: {6}.*\n)*? {6}contents: write$/m.test(
      job.block
    )
  )
  assert.lengthOf(writers, 1)
  const [, release] = writers[0]
  const steps = [...release.block.matchAll(/^ {6}- (?:uses|name): (.+)$/gm)].map(([, step]) => step)
  assert.lengthOf(steps, 2)
  assert.match(steps[0], /^actions\/download-artifact@/)
  const runs = [...release.block.matchAll(/^ {8}run: (.+)$/gm)].map(([, run]) => run)
  assert.lengthOf(runs, 1)
  assert.equal(runs[0], '|')
  assert.match(release.block, /^ {10}gh release create /m)
  assert.match(release.block, /GITHUB_RUN_ATTEMPT/)
  assert.match(release.block, /matching-refs\/tags\/v\$VERSION/)
  assert.match(release.block, /notes_sha256/)
  assert.match(release.block, /GATE_COMMIT/)
  assert.match(release.block, /main changed after readiness was established/)
  assert.notInclude(release.block, 'actions/checkout')
  assert.notInclude(release.block, 'pnpm')
})

// The release job reads the gate's outputs; a renamed step id or key would empty them.
test('the release job receives the version, tarball and digest the gate wrote', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8')
  const all = jobs(workflow)
  const packageJob = all.get('package')?.block ?? ''
  const release = all.get('release')?.block ?? ''
  assert.match(packageJob, /^ {8}id: check$/m)
  for (const key of ['version', 'tarball', 'sha256', 'commit', 'notes_sha256']) {
    assert.include(packageJob, `${key}: \${{ steps.check.outputs.${key} }}`)
    assert.include(release, `\${{ needs.package.outputs.${key} }}`)
  }
  assert.include(release, 'needs: [package, readiness]')
})

test('packaging tests the release archive and checks the consumer digest before upload', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8')
  const block = jobs(workflow).get('package')?.block ?? ''
  const pack = block.indexOf('bash bin/release_check.sh')
  const consumer = block.indexOf('pnpm test:consumer -- --profile=latest')
  const digest = block.indexOf('.status == "passed" and .candidateSha256 == $sha256')
  const upload = block.indexOf('actions/upload-artifact@')
  assert.isAtLeast(pack, 0)
  assert.isAbove(consumer, pack)
  assert.isAbove(digest, consumer)
  assert.isAbove(upload, digest)
  assert.include(block, '--candidate-tarball="tmp/release/$TARBALL"')
  assert.include(block, 'TARBALL: ${{ steps.check.outputs.tarball }}')
  assert.include(block, 'SHA256: ${{ steps.check.outputs.sha256 }}')
})

test('the publication gate rejects a mismatched readiness receipt before any write command', async ({
  assert,
}) => {
  const workflow = await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8')
  const release = jobs(workflow).get('release')?.block ?? ''
  const script = release.match(/^ {8}run: \|\n((?:^ {10}.*\n)+)/m)?.[1]?.replace(/^ {10}/gm, '')
  if (!script) throw new Error('Could not read the release publication script from workflow.yml')

  const directory = await mkdtemp(join(tmpdir(), 'release-writer-'))
  try {
    await mkdir(join(directory, 'tmp/release'), { recursive: true })
    await writeFile(join(directory, 'tmp/release/candidate.tgz'), 'verified candidate')
    const archiveDigest = createHash('sha256')
      .update(await readFile(join(directory, 'tmp/release/candidate.tgz')))
      .digest('hex')
    const notes = `Release notes\n\nSHA-256: \`${archiveDigest}\`\n`
    await writeFile(join(directory, 'tmp/release/notes.md'), notes)
    const notesDigest = createHash('sha256').update(notes).digest('hex')
    const calls = join(directory, 'gh-calls')
    const gh = join(directory, 'gh')
    await writeFile(gh, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$GH_CALLS"\n', { mode: 0o755 })

    const result = spawnSync('bash', ['-c', script], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}${delimiter}${process.env.PATH}`,
        GH_CALLS: calls,
        GITHUB_REPOSITORY: 'demo/account-kit',
        GITHUB_SHA: 'a'.repeat(40),
        GITHUB_RUN_ATTEMPT: '1',
        VERSION: '1.2.3',
        TARBALL: 'candidate.tgz',
        SHA256: archiveDigest,
        COMMIT: 'a'.repeat(40),
        NOTES_SHA256: notesDigest,
        GATE_VERSION: '1.2.4',
        GATE_TARBALL: 'candidate.tgz',
        GATE_SHA256: archiveDigest,
        GATE_COMMIT: 'a'.repeat(40),
      },
    })
    assert.notEqual(result.status, 0, result.stderr)
    assert.include(result.stderr, 'Version differs from readiness gate')
    await assert.rejects(() => readFile(calls), /ENOENT/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
