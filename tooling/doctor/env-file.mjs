// Reads the subset of Docker Compose `.env` syntax that Keenpix's example uses:
// `KEY=value`, optional `export `, single or double quotes, and `#` comments.
// Values that contain `${...}` are kept but flagged, because Compose resolves
// them at run time and this tool never does.

const keyPattern = /^[A-Za-z_][A-Za-z0-9_.-]*$/
const lineBreakPattern = /\r?\n/
const exportPattern = /^export\s+/
const inlineCommentPattern = /\s+#.*$/

export function parseEnvFile(text) {
  const values = new Map()
  const interpolated = new Set()
  const duplicates = new Set()
  const invalidLines = []

  for (const [index, rawLine] of text.split(lineBreakPattern).entries()) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const assignment = line.replace(exportPattern, '')
    const equals = assignment.indexOf('=')
    const key = equals === -1 ? '' : assignment.slice(0, equals).trim()
    if (!keyPattern.test(key)) {
      invalidLines.push(index + 1)
      continue
    }

    let value = assignment.slice(equals + 1).trim()
    const quote = value[0]
    if (quote === '"' || quote === "'") {
      const end = value.indexOf(quote, 1)
      if (end === -1) {
        invalidLines.push(index + 1)
        continue
      }
      value = value.slice(1, end)
    } else {
      // An unquoted ` #` starts a comment, as in Compose.
      value = value.replace(inlineCommentPattern, '')
    }

    if (values.has(key)) {
      duplicates.add(key)
    }
    values.set(key, value)
    if (quote !== "'" && value.includes('${')) {
      interpolated.add(key)
    } else {
      interpolated.delete(key)
    }
  }

  return { duplicates: [...duplicates], interpolated, invalidLines, values }
}
