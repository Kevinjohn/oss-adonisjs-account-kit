import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from '@japa/runner'
import { createMarkdownProcessor } from '@astrojs/markdown-remark'
import { repoRoot, trackedMarkdown } from './helpers/tracked_markdown.ts'

/** Tracked Markdown outside dependencies; ignored local notes are not published. */
function trackedDocuments(): string[] {
  // The changelog records renamed files, so its old paths are history, not links.
  return trackedMarkdown(['**/*.md']).filter((name) => name !== 'CHANGELOG.md')
}

function trackedPaths(): Set<string> {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return new Set(
    result.stdout
      .split('\0')
      .filter(Boolean)
      .map((path) => posix.normalize(path))
  )
}

test('every relative Markdown link points at a tracked path', async ({ assert }) => {
  const broken: string[] = []
  const tracked = trackedPaths()
  const trackedDirectories = new Set<string>(['.'])
  for (const path of tracked) {
    let directory = posix.dirname(path)
    while (directory !== '.') {
      trackedDirectories.add(directory)
      directory = posix.dirname(directory)
    }
  }
  let checked = 0
  for (const document of trackedDocuments()) {
    const source = await readFile(join(repoRoot, document), 'utf8')
    const text = source.replace(/```[\s\S]*?```/g, '')
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z][a-z\d+.-]*:|#)/i.test(target)) continue
      const path = decodeURIComponent(target.split('#')[0])
      checked++
      const linked = posix.normalize(posix.join(posix.dirname(document), path))
      const directory = linked.replace(/\/+$/, '') || '.'
      const isTracked = tracked.has(linked) || trackedDirectories.has(directory)
      if (!isTracked) broken.push(`${document}: ${target}`)
    }
  }
  assert.isAbove(checked, 0)
  assert.deepEqual(broken, [])
})

test('siteHref maps Markdown links to Astro routes before the static build moves section pages', async ({
  assert,
}) => {
  const { siteHref } = await import(pathToFileURL(join(repoRoot, 'docs/src/site.mjs')).href)
  assert.equal(
    siteHref('guide/getting-started.md', '../reference/README.md#api-and-operations'),
    '/oss-adonisjs-account-kit/reference.html#api-and-operations'
  )
  assert.equal(
    siteHref('guide/setup.md', './authentication.md#configuration'),
    '/oss-adonisjs-account-kit/guide/authentication.html#configuration'
  )
})

test('siteHref distinguishes Pages links, repository files and external destinations', async ({
  assert,
}) => {
  const { siteHref } = await import(pathToFileURL(join(repoRoot, 'docs/src/site.mjs')).href)
  const base = '/oss-adonisjs-account-kit/'
  const repository = 'https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/main/'
  const fromGuide = (href: string) => siteHref('guide/setup.md', href)
  assert.equal(fromGuide('../'), base)
  assert.equal(fromGuide('../README.md'), base)
  assert.equal(fromGuide('#before-you-start'), '#before-you-start')
  assert.equal(fromGuide('https://adonisjs.com/'), 'https://adonisjs.com/')
  assert.equal(fromGuide('../../README.md'), repository + 'README.md')
  assert.equal(
    fromGuide('../maintainers/verification.md#changelog-link-policy'),
    repository + 'docs/maintainers/verification.md#changelog-link-policy'
  )
  assert.equal(fromGuide(base + 'favicon.svg'), base + 'favicon.svg')
  assert.equal(
    fromGuide('https://kevinjohn.github.io' + base + 'reference/api/'),
    base + 'reference/api.html'
  )
})

test('canonical URLs distinguish the API index, its index module and ordinary guide pages', async ({
  assert,
}) => {
  const { pageId, publicUrl } = await import(
    pathToFileURL(join(repoRoot, 'docs/src/site.mjs')).href
  )
  const home = 'https://kevinjohn.github.io/oss-adonisjs-account-kit/'
  assert.equal(publicUrl({ id: '', filePath: 'README.md' }), home)
  for (const [filePath, expected] of [
    ['reference/README.md', 'reference/'],
    ['reference/api/index.md', 'reference/api/'],
    ['reference/api/index/index.md', 'reference/api/index/'],
    ['guide/getting-started.md', 'guide/getting-started.html'],
  ] as const) {
    assert.equal(publicUrl({ id: pageId(filePath), filePath }), home + expected)
  }
  assert.notEqual(pageId('reference/api/index.md'), pageId('reference/api/index/index.md'))
})

// Packed Markdown and GitHub readers follow absolute links to this repository's main branch.
test('absolute links to the main branch point at tracked paths', async ({ assert }) => {
  const tracked = trackedPaths()
  const broken: string[] = []
  let checked = 0
  const prefix =
    /https:\/\/github\.com\/Kevinjohn\/oss-adonisjs-account-kit\/(?:blob|tree)\/main\/([^)\s#>"]+)/g
  for (const document of trackedMarkdown(['**/*.md'])) {
    const source = await readFile(join(repoRoot, document), 'utf8')
    for (const [, target] of source.matchAll(prefix)) {
      checked++
      const path = decodeURIComponent(target).replace(/\/+$/, '')
      if (!tracked.has(path) && ![...tracked].some((file) => file.startsWith(`${path}/`)))
        broken.push(`${document}: ${target}`)
    }
  }
  assert.isAbove(checked, 0)
  assert.deepEqual(broken, [])
})

test('recipe guides direct readers to patches from their Account Kit revision', async ({
  assert,
}) => {
  const movingPatch =
    'https://github.com/Kevinjohn/oss-adonisjs-account-kit/blob/main/docs/recipes/patches'
  const broken: string[] = []
  for (const document of trackedMarkdown(['docs/guide/**/*.md', 'docs/recipes/**/*.md'])) {
    const source = await readFile(join(repoRoot, document), 'utf8')
    if (source.includes(movingPatch)) broken.push(document)
  }
  assert.deepEqual(broken, [])
})

const siteMarkdown = createMarkdownProcessor({ syntaxHighlight: false })

/** Published guides use Astro's Markdown heading IDs; repository readers use GitHub anchors. */
async function headingAnchors(document: string, onSite: boolean): Promise<Set<string>> {
  const source = await readFile(join(repoRoot, document), 'utf8')
  if (onSite) {
    const markdown = await siteMarkdown
    const rendered = await markdown.render(source, {
      fileURL: pathToFileURL(join(repoRoot, document)),
    })
    const anchors = new Set(rendered.metadata.headings.map((heading) => heading.slug))
    for (const [, id] of rendered.code.matchAll(/\bid=["']([^"']+)["']/g)) anchors.add(id)
    return anchors
  }
  const headings = source.replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} (.+)$/gm)
  return new Set(
    [...headings].map(([, heading]) =>
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, '')
        .replace(/ /g, '-')
    )
  )
}

test('every anchor in a relative Markdown link names a heading', async ({ assert }) => {
  const broken: string[] = []
  let checked = 0
  const anchorsByDocument = new Map<string, Promise<Set<string>>>()
  const isSiteDocument = (path: string) =>
    path.startsWith('docs/') && !path.startsWith('docs/maintainers/')
  for (const document of trackedDocuments()) {
    const source = await readFile(join(repoRoot, document), 'utf8')
    const text = source.replace(/```[\s\S]*?```/g, '')
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][a-z\d+.-]*:/i.test(target) || !target.includes('#')) continue
      const [path, anchor] = target.split('#')
      const linked = path ? posix.join(posix.dirname(document), path) : document
      if (!linked.endsWith('.md') || !existsSync(join(repoRoot, linked))) continue
      checked++
      const onSite = isSiteDocument(document) && isSiteDocument(linked)
      const key = `${onSite}:${linked}`
      if (!anchorsByDocument.has(key)) {
        anchorsByDocument.set(key, headingAnchors(linked, onSite))
      }
      const anchors = await anchorsByDocument.get(key)!
      if (!anchors.has(decodeURIComponent(anchor))) broken.push(`${document}: ${target}`)
    }
  }
  assert.isAbove(checked, 0)
  assert.deepEqual(broken, [])
}).timeout(10_000)

/** Paths in the npm tarball; Markdown there is read without the rest of the repository. */
function packedFiles(): Set<string> {
  // The docs ship from source, so listing them does not need the prepare build.
  const packed = spawnSync(
    'pnpm',
    ['--config.ignore-scripts=true', 'pack', '--dry-run', '--json'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    }
  )
  if (packed.status !== 0) throw new Error(packed.stderr)
  return new Set(JSON.parse(packed.stdout).files.map((file: { path: string }) => file.path))
}

test('relative links in packed Markdown stay inside the package', async ({ assert }) => {
  const files = packedFiles()
  const broken: string[] = []
  // npm rewrites the README's relative links to the repository, so only other files count.
  for (const document of [...files].filter((f) => f.endsWith('.md') && f !== 'README.md')) {
    const source = await readFile(join(repoRoot, document), 'utf8')
    // Docs images are left out of the package; npm readers do not render them.
    const text = source.replace(/```[\s\S]*?```/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z][a-z\d+.-]*:|#)/i.test(target)) continue
      const path = posix.normalize(posix.join(posix.dirname(document), target.split('#')[0]))
      if (!files.has(path) && ![...files].some((file) => file.startsWith(`${path}/`)))
        broken.push(`${document}: ${target}`)
    }
  }
  assert.deepEqual(broken, [])
})
