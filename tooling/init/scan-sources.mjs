import { readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { readProjectFile } from './safe-fs.mjs'
import { isPublicHostname } from './validate.mjs'

const MAX_FILES = 10_000
const MAX_TAG_LENGTH = 2000
const SOURCE_EXTENSIONS = new Set([
  '.cjs',
  '.cts',
  '.js',
  '.jsx',
  '.mdx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx',
  '.vue',
])
const IGNORED_DIRECTORIES = new Set([
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'public',
])
const TAGS = {
  next: /<(img)(?=[\s/])/g,
  nuxt: /<(img|NuxtImg|NuxtPicture|nuxt-img|nuxt-picture)(?=[\s/])/g,
}
const TAG_NAMES = { 'nuxt-img': 'NuxtImg', 'nuxt-picture': 'NuxtPicture' }
const NEXT_IMAGE_IMPORT_RE =
  /import\s+([\w$]+)(?:\s*,\s*\{[^}]*\})?\s+from\s+['"]next\/image['"]/
const LEGACY_IMAGE_RE = /['"]next\/(?:legacy|future)\/image['"]/
const LITERAL_SRC_RE = /\ssrc\s*=\s*(?:\{\s*)?(["'`])([^"'`]*)\1/
const URL_RE = /https?:\/\/[^\s"'`<>\\]+/gi
const REMOTE_RE = /^https?:\/\//i
const TRAILING_PUNCTUATION_RE = /[),;.\]}]+$/
const IMAGE_PATH_RE = /\.(?:avif|gif|heic|heif|jpe?g|png|svg|tiff?|webp)$/i
const TEMPLATE_HOST_RE = /[${}]/
const IMG_SRC_POLICY_RE = /\bimg-src\b/

/** Calls visit(text) for each source file. Links and dot directories are skipped. */
export function visitSources(root, visit) {
  const summary = { complete: true, files: 0, skippedFiles: 0 }
  const directories = ['']
  while (directories.length) {
    const directory = directories.pop()
    let entries
    try {
      entries = readdirSync(join(root, directory), { withFileTypes: true })
    } catch {
      summary.complete = false
      continue
    }
    for (const entry of entries) {
      const path = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (
          !(entry.name.startsWith('.') || IGNORED_DIRECTORIES.has(entry.name))
        ) {
          directories.push(path)
        }
        continue
      }
      if (!SOURCE_EXTENSIONS.has(extname(entry.name))) {
        continue
      }
      const text =
        summary.files < MAX_FILES ? readProjectFile(root, path) : undefined
      if (text === undefined) {
        summary.complete = false
        summary.skippedFiles += 1
        continue
      }
      summary.files += 1
      visit(text)
    }
  }
  return summary
}

/** Estimates image usage from source text. Only public hostnames are returned. */
export function scanImages(root, framework) {
  const elements = {}
  const sources = { dynamic: 0, local: 0, remote: 0 }
  const hostnames = new Map()
  let privateReferences = 0
  let legacyFiles = 0
  let hasImagePolicy = false

  const scan = visitSources(root, (text) => {
    const tags = [...text.matchAll(TAGS[framework])].map((match) => ({
      end: match.index + match[0].length,
      name: TAG_NAMES[match[1]] ?? match[1],
    }))
    if (framework === 'next') {
      const localName = NEXT_IMAGE_IMPORT_RE.exec(text)?.[1]
      if (localName) {
        const pattern = new RegExp(
          `<${localName.replaceAll('$', '\\$')}(?=[\\s/])`,
          'g',
        )
        for (const match of text.matchAll(pattern)) {
          tags.push({ end: match.index + match[0].length, name: 'next/image' })
        }
      }
      legacyFiles += LEGACY_IMAGE_RE.test(text) ? 1 : 0
    }
    hasImagePolicy ||= IMG_SRC_POLICY_RE.test(text)

    const imageUrlOffsets = new Set()
    for (const { end, name } of tags) {
      elements[name] = (elements[name] ?? 0) + 1
      const attributes = text.slice(end, end + MAX_TAG_LENGTH).split('<', 1)[0]
      const literal = LITERAL_SRC_RE.exec(attributes)
      if (!literal || literal[2].startsWith('${')) {
        sources.dynamic += 1
      } else if (REMOTE_RE.test(literal[2])) {
        sources.remote += 1
        imageUrlOffsets.add(
          end + literal.index + literal[0].length - literal[2].length - 1,
        )
      } else {
        sources.local += 1
      }
    }

    for (const match of text.matchAll(URL_RE)) {
      let url
      try {
        url = new URL(match[0].replace(TRAILING_PUNCTUATION_RE, ''))
      } catch {
        continue
      }
      const isImage =
        imageUrlOffsets.has(match.index) || IMAGE_PATH_RE.test(url.pathname)
      // A template such as https://${host}/a.png does not name a host.
      if (!isImage || TEMPLATE_HOST_RE.test(url.host)) {
        continue
      }
      if (isPublicHostname(url.hostname)) {
        hostnames.set(url.hostname, (hostnames.get(url.hostname) ?? 0) + 1)
      } else {
        privateReferences += 1
      }
    }
  })

  return {
    elements,
    hasImagePolicy,
    hostnames,
    legacyFiles,
    privateReferences,
    scan,
    sources,
  }
}
