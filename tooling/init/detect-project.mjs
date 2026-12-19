import { InitError } from './errors.mjs'
import { inspectPath, readProjectFile } from './safe-fs.mjs'

const CONFIG_EXTENSIONS = ['ts', 'mts', 'js', 'mjs', 'cjs']
const LOCKFILES = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
}
const MINIMUM_MAJOR = { next: 13, nuxt: 3 }
const MAJOR_RE = /^[\^~>=v\s]*(\d+)(?:\.|$|\s|-)/
const PACKAGE_MANAGER_RE = /^(npm|pnpm|yarn|bun)@/
// Strings are matched first so that "https://" is not read as a comment.
const STRING_OR_COMMENT_RE =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g

function readPackage(root) {
  const text = readProjectFile(root, 'package.json')
  if (text === undefined) {
    throw new InitError(
      'no-package',
      'No readable package.json in the project directory. Pass the app directory with --cwd.',
    )
  }
  try {
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value
    }
  } catch {
    // Reported below without quoting the file.
  }
  throw new InitError('invalid-package', 'package.json is not a JSON object.')
}

export function detectProject(root, requested = {}) {
  const manifest = readPackage(root)
  const dependencies = {
    ...manifest.devDependencies,
    ...manifest.dependencies,
  }
  // Only the major leaves this function: a range can be a private git URL.
  const getMajor = (name) => {
    const match = MAJOR_RE.exec(String(dependencies[name] ?? ''))
    return match ? Number(match[1]) : null
  }

  const found = ['next', 'nuxt'].filter((name) => dependencies[name])
  if (requested.framework && !found.includes(requested.framework)) {
    throw new InitError(
      'framework-mismatch',
      `${requested.framework} is not a dependency of this project.`,
    )
  }
  if (!found.length) {
    throw new InitError(
      'unsupported-framework',
      'Neither next nor nuxt is a dependency of this project. In a monorepo, pass the app directory with --cwd.',
    )
  }
  if (found.length > 1 && !requested.framework) {
    throw new InitError(
      'ambiguous-framework',
      'Both next and nuxt are dependencies. Choose one with --framework.',
    )
  }
  const framework = requested.framework ?? found[0]
  const major = getMajor(framework)
  if (major !== null && major < MINIMUM_MAJOR[framework]) {
    throw new InitError(
      'unsupported-version',
      `@keenpix/${framework} needs ${framework} ${MINIMUM_MAJOR[framework]} or later.`,
    )
  }

  const declaredManager = PACKAGE_MANAGER_RE.exec(manifest.packageManager)?.[1]
  const lockfile = Object.keys(LOCKFILES).find(
    (name) => inspectPath(root, name) === 'file',
  )
  const configPath = CONFIG_EXTENSIONS.map(
    (extension) => `${framework}.config.${extension}`,
  ).find((path) => inspectPath(root, path) !== 'missing')
  const isDirectory = (path) => inspectPath(root, path) === 'directory'

  return {
    config: configPath
      ? readProjectFile(root, configPath)?.replace(
          STRING_OR_COMMENT_RE,
          (_, string) => string ?? ' ',
        )
      : undefined,
    configPath,
    framework,
    hasNuxtImage: Boolean(dependencies['@nuxt/image']),
    major,
    nuxtImageMajor:
      requested.nuxtImageMajor ??
      // A new install resolves to the current major.
      (dependencies['@nuxt/image'] ? getMajor('@nuxt/image') : 2),
    packageInstalled: Boolean(dependencies[`@keenpix/${framework}`]),
    packageManager: declaredManager ?? LOCKFILES[lockfile] ?? 'npm',
    typescript: inspectPath(root, 'tsconfig.json') === 'file',
    // Next.js ignores src/app and src/pages when a root-level one exists.
    usesSrcDirectory:
      !(isDirectory('app') || isDirectory('pages')) &&
      (isDirectory('src/app') || isDirectory('src/pages')),
  }
}
