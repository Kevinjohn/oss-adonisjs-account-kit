import { createHash } from 'node:crypto'
import { access, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'

export interface SuiteArchive {
  name: string
  repository: string
  version: string
  commit: string
  sha256: string
  path: string
}

export async function digest(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

function absolutePath(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined
  if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path`)
  return resolve(value)
}

export async function readSuiteArchives(
  value = process.env.SUITE_ARCHIVES
): Promise<SuiteArchive[]> {
  if (value === undefined) return []
  const path = absolutePath(value, 'SUITE_ARCHIVES')!
  const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { archives?: unknown }).archives)
  ) {
    throw new Error('SUITE_ARCHIVES must contain an archives array')
  }
  const archives = (parsed as { archives: unknown[] }).archives
  if (archives.length !== 11)
    throw new Error(`SUITE_ARCHIVES must contain all 11 archives; found ${archives.length}`)
  const seen = new Set<string>()
  for (const entry of archives) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid SUITE_ARCHIVES entry')
    const archive = entry as Partial<SuiteArchive>
    for (const key of ['name', 'repository', 'version', 'commit', 'sha256', 'path'] as const) {
      if (typeof archive[key] !== 'string' || archive[key].length === 0)
        throw new Error(`Invalid SUITE_ARCHIVES entry: ${key} is required`)
    }
    if (!isAbsolute(archive.path!))
      throw new Error(`Archive path must be absolute: ${archive.path}`)
    if (!/^[a-f0-9]{64}$/.test(archive.sha256!))
      throw new Error(`Invalid SHA-256 for suite archive ${archive.name}`)
    if (seen.has(archive.name!)) throw new Error(`Duplicate suite archive: ${archive.name}`)
    seen.add(archive.name!)
    await access(archive.path!)
    if ((await digest(archive.path!)) !== archive.sha256)
      throw new Error(`Suite archive digest mismatch: ${archive.name}`)
  }
  return archives as SuiteArchive[]
}

export async function verifyCandidate(path: string): Promise<string> {
  const candidate = absolutePath(path, 'SUITE_CANDIDATE_TARBALL')!
  const expected = process.env.SUITE_CANDIDATE_SHA256
  if (!expected || !/^[a-f0-9]{64}$/.test(expected))
    throw new Error('SUITE_CANDIDATE_SHA256 must be a lowercase SHA-256 digest')
  const actual = await digest(candidate)
  if (actual !== expected) throw new Error('Candidate archive digest mismatch')
  return actual
}

export function assertCandidatePath(candidatePath: string | undefined) {
  const suitePath = process.env.SUITE_CANDIDATE_TARBALL
  if (!suitePath) return
  if (candidatePath && resolve(candidatePath) !== resolve(suitePath))
    throw new Error('Conflicting --candidate-tarball and SUITE_CANDIDATE_TARBALL paths')
}

export async function writeSuiteEvidence(
  packageName: string,
  version: string,
  sha256: string,
  profile: string,
  database: string
) {
  const destination = absolutePath(process.env.SUITE_CONSUMER_EVIDENCE, 'SUITE_CONSUMER_EVIDENCE')
  if (!destination) return
  const evidence = {
    name: packageName,
    version,
    sha256,
    profile,
    database,
    archives: { [packageName]: sha256 },
  }
  const { mkdir } = await import('node:fs/promises')
  const { dirname } = await import('node:path')
  await mkdir(dirname(destination), { recursive: true })
  await writeFile(destination, JSON.stringify(evidence, null, 2) + '\n')
}

export function requireSuiteInputs() {
  if (!process.env.SUITE_CANDIDATE_TARBALL) return false
  for (const name of ['SUITE_CANDIDATE_SHA256', 'SUITE_ARCHIVES', 'SUITE_CONSUMER_EVIDENCE']) {
    if (!process.env[name]) throw new Error(`${name} is required with SUITE_CANDIDATE_TARBALL`)
  }
  return true
}
