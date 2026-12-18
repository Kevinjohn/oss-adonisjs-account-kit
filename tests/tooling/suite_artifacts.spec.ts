import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertCandidatePath,
  readSuiteArchives,
  verifyCandidate,
  writeSuiteEvidence,
} from '../../bin/helpers/consumer/suite_artifacts.ts'

test('suite candidate and archive digests reject substitutes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'account-kit-suite-artifacts-'))
  const previous = { ...process.env }
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  try {
    const candidate = join(root, 'candidate.tgz')
    writeFileSync(candidate, 'candidate bytes')
    process.env.SUITE_CANDIDATE_TARBALL = candidate
    process.env.SUITE_CANDIDATE_SHA256 = hash('candidate bytes')
    process.env.SUITE_CONSUMER_EVIDENCE = join(root, 'nested', 'evidence.json')
    const archives = Array.from({ length: 11 }, (_, index) => {
      const path = join(root, `archive-${index}.tgz`)
      writeFileSync(path, `archive ${index}`)
      return {
        name: `package-${index}`,
        repository: `repo-${index}`,
        version: '1.0.0',
        commit: 'deadbeef',
        sha256: hash(`archive ${index}`),
        path,
      }
    })
    const manifest = join(root, 'archives.json')
    writeFileSync(manifest, JSON.stringify({ archives }))
    process.env.SUITE_ARCHIVES = manifest
    assertCandidatePath(candidate)
    assert.throws(() => assertCandidatePath(join(root, 'substitute.tgz')), /Conflicting/)
    assert.equal(await verifyCandidate(candidate), hash('candidate bytes'))
    const loadedArchives = await readSuiteArchives()
    assert.equal(loadedArchives.length, 11)
    process.env.SUITE_CANDIDATE_SHA256 = hash('substitute bytes')
    await assert.rejects(verifyCandidate(candidate), /digest mismatch/)
    process.env.SUITE_CANDIDATE_SHA256 = hash('candidate bytes')
    const changed = {
      archives: archives.map((archive, index) =>
        index === 0 ? { ...archive, sha256: hash('substitute') } : archive
      ),
    }
    writeFileSync(manifest, JSON.stringify(changed))
    await assert.rejects(readSuiteArchives(), /digest mismatch/)
    writeFileSync(manifest, JSON.stringify({ archives: archives.slice(0, 10) }))
    await assert.rejects(readSuiteArchives(), /all 11 archives/)
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]
    Object.assign(process.env, previous)
    rmSync(root, { recursive: true, force: true })
  }
})

test('suite evidence contains the installed package identity and selected profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'account-kit-suite-evidence-'))
  const old = process.env.SUITE_CONSUMER_EVIDENCE
  const path = join(root, 'evidence.json')
  try {
    process.env.SUITE_CONSUMER_EVIDENCE = path
    await writeSuiteEvidence(
      '@kevinjohn/adonisjs-account-kit',
      '1.2.3',
      'a'.repeat(64),
      'floor',
      'pg'
    )
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
      name: '@kevinjohn/adonisjs-account-kit',
      version: '1.2.3',
      sha256: 'a'.repeat(64),
      profile: 'floor',
      database: 'pg',
      archives: { '@kevinjohn/adonisjs-account-kit': 'a'.repeat(64) },
    })
  } finally {
    if (old === undefined) delete process.env.SUITE_CONSUMER_EVIDENCE
    else process.env.SUITE_CONSUMER_EVIDENCE = old
    rmSync(root, { recursive: true, force: true })
  }
})
