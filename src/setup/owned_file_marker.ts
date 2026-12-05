import { createHash } from 'node:crypto'

const ownedMarkerTag = 'account-kit:owned sha256='

/**
 * Return the single-line comment prefix used for ownership markers in a setup-owned file,
 * or `null` for formats such as JSON that do not support comments.
 */
export function ownedFileMarkerPrefix(path: string): '//' | '#' | null {
  if (path.endsWith('.ts')) return '//'
  if (path === '.env.account-kit.example') return '#'
  return null
}

/**
 * Compute the SHA-256 ownership digest over a file's repository-relative path and body.
 */
export function computeOwnedDigest(path: string, body: string): string {
  return createHash('sha256').update(path).update('\0').update(body).digest('hex')
}

/**
 * Prepend the ownership marker line to a setup-owned file body when its format supports comments.
 */
export function stampOwnedFile(path: string, body: string): string {
  const prefix = ownedFileMarkerPrefix(path)
  if (!prefix) return body
  return `${prefix} ${ownedMarkerTag}${computeOwnedDigest(path, body)}\n${body}`
}

/**
 * Parse a leading ownership marker line, returning its recorded digest and remaining body.
 */
export function parseOwnedFileMarker(
  path: string,
  content: string
): { digest: string; body: string } | null {
  const prefix = ownedFileMarkerPrefix(path)
  if (!prefix) return null
  const lead = `${prefix} ${ownedMarkerTag}`
  if (!content.startsWith(lead)) return null
  const newline = content.indexOf('\n', lead.length)
  if (newline === -1) return null
  const digest = content.slice(lead.length, newline)
  if (!/^[0-9a-f]{64}$/.test(digest)) return null
  return { digest, body: content.slice(newline + 1) }
}

/**
 * Remove a leading ownership marker line if present.
 */
export function stripOwnedFileMarker(path: string, content: string): string {
  return parseOwnedFileMarker(path, content)?.body ?? content
}

/**
 * Return `true` when `content` carries an ownership marker whose digest matches its path and body.
 */
export function hasValidOwnedFileMarker(path: string, content: string): boolean {
  const parsed = parseOwnedFileMarker(path, content)
  return parsed !== null && parsed.digest === computeOwnedDigest(path, parsed.body)
}
