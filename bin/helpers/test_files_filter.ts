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

function normalizePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\.\//, '')
}

function matchesFilter(file: string, filter: string): boolean {
  const normalizedFile = normalizePath(file)
  const normalizedFilter = normalizePath(filter)
  const withoutExt = normalizedFile.replace(/\.ts$/, '')
  return (
    normalizedFile === normalizedFilter ||
    withoutExt === normalizedFilter ||
    normalizedFile.endsWith(`/${normalizedFilter}`) ||
    withoutExt.endsWith(`/${normalizedFilter}`)
  )
}

/** Returns any `--files` filter that matches zero discovered spec files. */
export function findUnmatchedFileFilters(
  argv: readonly string[],
  availableFiles: readonly string[]
): string[] {
  return parseFileFilters(argv).filter(
    (filter) => !availableFiles.some((file) => matchesFilter(file, filter))
  )
}
