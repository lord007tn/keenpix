import { mkdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { dirname } from 'node:path/posix'
import { InitError } from './errors.mjs'
import { getContentHash } from './plan.mjs'
import { createProjectFile, inspectPath, readProjectFile } from './safe-fs.mjs'
import { visitSources } from './scan-sources.mjs'
import { readState, STATE_DIRECTORY, STATE_PATH } from './state.mjs'

const NOT_EMPTY_CODES = new Set(['EEXIST', 'ENOENT', 'ENOTEMPTY'])

function removeEmptyDirectories(root, directories) {
  for (const directory of directories) {
    if (inspectPath(root, directory) !== 'directory') {
      continue
    }
    try {
      rmdirSync(join(root, directory))
    } catch (error) {
      // Files added by someone else keep the directory.
      if (!NOT_EMPTY_CODES.has(error.code)) {
        throw error
      }
    }
  }
}

/** Writes a ready plan. A failed write removes only what this call created. */
export function applyPlan(root, { files: [file] }) {
  const directories = [dirname(file.path), STATE_DIRECTORY]
  const createdDirectories = directories.filter(
    (directory) => inspectPath(root, directory) === 'missing',
  )
  const state = {
    schemaVersion: 1,
    createdDirectories,
    file: { path: file.path, sha256: getContentHash(file.content) },
  }
  const madeDirectories = []
  const writtenFiles = []
  try {
    for (const directory of createdDirectories) {
      mkdirSync(join(root, directory))
      madeDirectories.push(directory)
    }
    // State goes first so that undo also works after an interrupted run.
    createProjectFile(root, STATE_PATH, `${JSON.stringify(state, null, 2)}\n`)
    writtenFiles.push(STATE_PATH)
    createProjectFile(root, file.path, file.content)
  } catch (error) {
    for (const path of writtenFiles) {
      unlinkSync(join(root, path))
    }
    removeEmptyDirectories(root, madeDirectories)
    throw error instanceof InitError
      ? error
      : new InitError(
          'write-failed',
          'The files could not be created. Check permissions and existing files.',
        )
  }
}

function hasReferences(root, path) {
  const specifier = path.startsWith('providers/')
    ? 'providers/keenpix'
    : 'keenpix-image'
  const pattern = new RegExp(
    `["'\`](?:[^"'\`\\n]*/)?${specifier}(?:\\.[jt]sx?)?["'\`]`,
  )
  let found = false
  const scan = visitSources(root, (text) => {
    found ||= pattern.test(text)
  })
  return { complete: scan.complete, found }
}

/** Deletes the generated file only while it is unedited and unused. */
export function undoChanges(root) {
  if (inspectPath(root, STATE_PATH) === 'missing') {
    return { status: 'nothing-to-undo', conflicts: [], removed: [], risks: [] }
  }
  const { createdDirectories, file } = readState(root)
  const exists = inspectPath(root, file.path) !== 'missing'
  const current = readProjectFile(root, file.path)
  const conflicts = []
  const risks = []

  if (exists) {
    if (current === undefined || getContentHash(current) !== file.sha256) {
      conflicts.push({
        code: 'modified-file',
        message: `${file.path} changed after init. Review and delete it yourself, then run undo again.`,
      })
    }
    const references = hasReferences(root, file.path)
    if (references.found) {
      conflicts.push({
        code: 'file-in-use',
        message: `${file.path} is still referenced. Remove its imports and provider registration first.`,
      })
    } else if (!references.complete) {
      conflicts.push({
        code: 'incomplete-scan',
        message:
          'Some source files could not be checked for references. Review them before removing the integration.',
      })
    }
  }
  if (conflicts.length) {
    return { status: 'conflict', conflicts, removed: [], risks }
  }

  const removed = [...(exists ? [file.path] : []), STATE_PATH]
  for (const path of removed) {
    unlinkSync(join(root, path))
  }
  removeEmptyDirectories(root, createdDirectories)
  return { status: 'undone', conflicts, removed, risks }
}
