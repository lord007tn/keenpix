import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { InitError } from './errors.mjs'

const MAX_TEXT_BYTES = 1_000_000

export function resolveRoot(cwd) {
  try {
    const root = realpathSync.native(cwd)
    if (lstatSync(root).isDirectory()) {
      return root
    }
  } catch {
    // Reported below without echoing the path.
  }
  throw new InitError('invalid-cwd', '--cwd must be an existing directory.')
}

/**
 * Describes a project-relative path without following any link in it.
 * Returns 'missing', 'file', 'directory' or 'unsafe'.
 */
export function inspectPath(root, path) {
  let current = root
  const segments = path.split('/')
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) {
      return 'missing'
    }
    if (stat.isDirectory()) {
      continue
    }
    return index === segments.length - 1 && stat.isFile() ? 'file' : 'unsafe'
  }
  return 'directory'
}

/** Returns undefined when the path is missing, linked, too large or unreadable. */
export function readProjectFile(root, path) {
  if (inspectPath(root, path) !== 'file') {
    return
  }
  let descriptor
  try {
    // O_NOFOLLOW is unavailable on Windows; inspectPath covers links there.
    // biome-ignore lint/suspicious/noBitwiseOperators: fs open flags are a bit mask.
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
    descriptor = openSync(join(root, path), flags)
    if (fstatSync(descriptor).size <= MAX_TEXT_BYTES) {
      return readFileSync(descriptor, 'utf8')
    }
  } catch {
    // Treated the same as an unreadable file.
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor)
    }
  }
}

/** Creates a new file. Exclusive mode never overwrites or follows a final link. */
export function createProjectFile(root, path, content) {
  const parent = path.split('/').slice(0, -1).join('/')
  if (parent && inspectPath(root, parent) !== 'directory') {
    throw new InitError('unsafe-path', `${parent} is not a regular directory.`)
  }
  const target = join(root, path)
  const descriptor = openSync(target, 'wx')
  try {
    writeFileSync(descriptor, content)
  } catch (error) {
    unlinkSync(target)
    throw error
  } finally {
    closeSync(descriptor)
  }
}
