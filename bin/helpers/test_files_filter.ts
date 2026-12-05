/** Extracts every `--files` filter from CLI arguments (both `--files=a,b` and `--files a`). */
export function parseFileFilters(argv: readonly string[]): string[] {
  const filters: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    let raw: string | undefined
    if (arg.startsWith('--files=')) raw = arg.slice('--files='.length)
    else if (arg === '--files' && index + 1 < argv.length) raw = argv[++index]
    if (!raw) continue
    for (const part of raw.split(',')) {
      const trimmed = part.trim()
      if (trimmed) filters.push(trimmed)
    }
  }
  return filters
}

const TEST_FILE_SUFFIX = /(\.spec|\.test)?\.[js|ts|jsx|tsx|mjs|mts|cjs|cts]+$/

/**
 * Mirrors `FilesManager.grep` in `@japa/runner` 5.4, so the guard rejects only filters Japa
 * itself would ignore: a path suffix, or per-segment suffixes with `*` as a wildcard segment.
 */
function matchesFilter(file: string, filter: string): boolean {
  const filename = file.replaceAll('\\', '/')
  if (filename.endsWith(filter)) return true
  const fileSegments = filename.replace(TEST_FILE_SUFFIX, '').split('/').reverse()
  return filter
    .split('/')
    .reverse()
    .every(
      (segment, index) =>
        Boolean(fileSegments[index]) && (segment === '*' || fileSegments[index]!.endsWith(segment))
    )
}

/** Returns any `--files` filter that matches zero discovered spec files (absolute paths). */
export function findUnmatchedFileFilters(
  argv: readonly string[],
  availableFiles: readonly string[]
): string[] {
  return parseFileFilters(argv).filter(
    (filter) => !availableFiles.some((file) => matchesFilter(file, filter))
  )
}
