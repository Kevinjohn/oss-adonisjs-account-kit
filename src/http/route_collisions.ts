import type { ExistingRoute, ManagedRoute, RoutePatternToken } from './route_types.ts'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'

export type { ExistingRoute, RoutePatternToken } from './route_types.ts'

type RouteParameter = { value: string; suffix: string; matcher?: RegExp }
type RouteSegment =
  | { kind: 'literal'; value: string }
  | { kind: 'wildcard' }
  | ({ kind: 'parameter' | 'optional_parameter' } & RouteParameter)

// Translate the native AdonisJS token codes at the boundary only.
const nativeKinds = ['literal', 'parameter', 'wildcard', 'optional_parameter'] as const
function interpretNativeSegment(token: RoutePatternToken): RouteSegment {
  const kind = nativeKinds[token.type]
  switch (kind) {
    case 'literal':
      return { kind, value: token.val }
    case 'wildcard':
      return { kind }
    case 'parameter':
    case 'optional_parameter':
      return { kind, value: token.val, suffix: token.end, matcher: token.matcher }
  }
}

function tokenizeRoutePath(path: string, matchers: ExistingRoute['matchers'] = {}): RouteSegment[] {
  return path
    .replace(/\/+$/, '')
    .split('/')
    .filter(Boolean)
    .map((part) => {
      if (part === '*') return { kind: 'wildcard' }
      if (!part.startsWith(':')) return { kind: 'literal', value: part }
      const name = part.slice(1)
      const dot = name.indexOf('.')
      const key = name.slice(0, dot === -1 ? undefined : dot).replace(/\?$/, '')
      return {
        kind: part.includes('?') ? 'optional_parameter' : 'parameter',
        value: key,
        suffix: dot === -1 ? '' : name.slice(dot),
        matcher: matchers?.[key]?.match,
      }
    })
}

// Recognize a standalone lookahead without nested groups or character classes. It consumes no
// input, so a sticky matcher in this subset cannot advance from its initial index.
const simpleLookahead = /^\(\?[=!](?:\\.|[^\\()[\]])*\)$/

function matcherAccepts(matcher: RegExp, value: string): boolean {
  // AdonisJS can reuse a matcher across requests. Keep the conservative overlap check when a
  // sticky matcher may start at an index left by an earlier match.
  const mayStartLater =
    matcher.sticky && (matcher.lastIndex !== 0 || !simpleLookahead.test(matcher.source))
  const flags = mayStartLater ? matcher.flags.replace('y', '') : matcher.flags
  return new RegExp(matcher.source, flags).test(value)
}

function overlapsSegment(left: RouteSegment, right: RouteSegment): boolean {
  const accepts = (token: RouteSegment, value: string) =>
    token.kind === 'wildcard' ||
    (token.kind === 'literal'
      ? token.value === value
      : value.endsWith(token.suffix) && (!token.matcher || matcherAccepts(token.matcher, value)))
  if (left.kind === 'literal') return accepts(right, left.value)
  if (right.kind === 'literal') return accepts(left, right.value)
  if (left.kind === 'wildcard' || right.kind === 'wildcard') return true
  // Managed parameters have no additional matcher; a constrained application
  // parameter may still intersect them when their literal suffixes intersect.
  return left.suffix.endsWith(right.suffix) || right.suffix.endsWith(left.suffix)
}

export function doPathsOverlap(existing: ExistingRoute, managedPath: string): boolean {
  const left =
    existing.tokens?.map(interpretNativeSegment) ??
    tokenizeRoutePath(existing.path, existing.matchers)
  const right = tokenizeRoutePath(managedPath)
  const visited = new Set<string>()

  // The tree matcher can traverse missing parameter segments at the end of a
  // request, but only an optional segment restores a terminal route match.
  // A suffix-bearing parameter cannot be traversed without a segment.
  function acceptsMissingTail(tokens: readonly RouteSegment[], index: number): boolean {
    let terminalAllowed = true
    for (const token of tokens.slice(index)) {
      if (token.kind === 'literal' || token.kind === 'wildcard' || token.suffix !== '') return false
      terminalAllowed = token.kind === 'optional_parameter'
    }
    return terminalAllowed
  }

  function intersects(i: number, j: number): boolean {
    const key = `${i}:${j}`
    if (visited.has(key)) return false
    visited.add(key)
    if (i === left.length) return acceptsMissingTail(right, j)
    if (j === right.length) return acceptsMissingTail(left, i)
    if (i < left.length && left[i].kind === 'wildcard') {
      // A wildcard must consume at least one trailing segment.
      if (j < right.length && (intersects(i + 1, j + 1) || intersects(i, j + 1))) return true
    }
    if (j < right.length && right[j].kind === 'wildcard') {
      if (i < left.length && (intersects(i + 1, j + 1) || intersects(i + 1, j))) return true
    }
    return overlapsSegment(left[i], right[j]) && intersects(i + 1, j + 1)
  }

  return intersects(0, 0)
}

/** The error message for a managed route that overlaps an application route. */
export function formatCollisionMessage(route: ManagedRoute, collision: ExistingRoute): string {
  return `Managed route collision: ${route.method} ${route.path} overlaps ${collision.name ?? 'an application route'}`
}

/** Check an application route as AdonisJS processes queued definitions. */
export function assertManagedRouteCollisions(
  managed: readonly ManagedRoute[],
  existing: readonly ExistingRoute[]
): void {
  for (const route of managed) {
    const collision = existing.find(
      (candidate) =>
        candidate.name !== `accountKit.${route.name}` &&
        candidate.method.toUpperCase() === route.method &&
        doPathsOverlap(candidate, route.path)
    )
    if (collision) throw new InvalidArgumentsException(formatCollisionMessage(route, collision))
  }
}
