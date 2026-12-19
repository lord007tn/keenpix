import { InitError } from './errors.mjs'
import { readProjectFile } from './safe-fs.mjs'

export const STATE_DIRECTORY = '.keenpix'
export const STATE_PATH = `${STATE_DIRECTORY}/init.json`

const SHA256_RE = /^[0-9a-f]{64}$/
// State is an editable project file, so undo only trusts paths listed here.
const DIRECTORIES_BY_FILE = {
  'components/keenpix-image.jsx': ['components'],
  'components/keenpix-image.tsx': ['components'],
  'providers/keenpix.ts': ['providers'],
  'src/components/keenpix-image.jsx': ['src/components'],
  'src/components/keenpix-image.tsx': ['src/components'],
}

export function readState(root) {
  try {
    const state = JSON.parse(readProjectFile(root, STATE_PATH))
    const { createdDirectories, file, schemaVersion } = state
    if (
      schemaVersion === 1 &&
      Object.hasOwn(DIRECTORIES_BY_FILE, file.path) &&
      SHA256_RE.test(file.sha256) &&
      createdDirectories.every((directory) =>
        [STATE_DIRECTORY, ...DIRECTORIES_BY_FILE[file.path]].includes(
          directory,
        ),
      )
    ) {
      return { createdDirectories, file }
    }
  } catch {
    // Reported below without quoting the file.
  }
  throw new InitError(
    'invalid-state',
    `${STATE_PATH} is not a valid init record. No files were changed.`,
  )
}
