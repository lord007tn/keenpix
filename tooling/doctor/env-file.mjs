// Reads the subset of Docker Compose `.env` syntax that Keenpix's example uses:
// `KEY=value`, optional `export `, single or double quotes, and `#` comments.
// Mark references without expanding variables or reading the process environment.

const keyPattern = /^[A-Za-z_][A-Za-z0-9_.-]*$/
const lineBreakPattern = /\r?\n/
const exportPattern = /^export\s+/
const inlineCommentPattern = /\s+#.*$/
const referenceStart = /[A-Za-z_{]/
const doubleEscapes = new Map([
  ['a', '\u0007'],
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['v', '\v'],
  ['0', '\\'],
  ['\\', '\\'],
  ['"', '"'],
  ['$', '$'],
])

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

    const raw = assignment.slice(equals + 1).trim()
    const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : undefined
    const input = quote ? raw : raw.replace(inlineCommentPattern, '')
    let value = ''
    let referenced = false
    let closed = !quote
    for (let i = quote ? 1 : 0; i < input.length; i++) {
      const char = input[i]
      const next = input[i + 1]
      if (char === quote) {
        const rest = input.slice(i + 1).trim()
        closed = !rest || rest.startsWith('#')
        break
      }
      if (char === '\\' && quote === '"' && doubleEscapes.has(next)) {
        value += doubleEscapes.get(next)
        i++
      } else if (char === '\\' && quote === "'" && next === "'") {
        value += next
        i++
      } else if (char === '$' && quote !== "'" && next === '$') {
        value += '$'
        i++
      } else {
        if (char === '$' && quote !== "'" && referenceStart.test(next ?? '')) {
          referenced = true
        }
        value += char
      }
    }
    if (!closed) {
      invalidLines.push(index + 1)
      continue
    }

    if (values.has(key)) {
      duplicates.add(key)
    }
    values.set(key, value)
    if (referenced) {
      interpolated.add(key)
    } else {
      interpolated.delete(key)
    }
  }

  return { duplicates: [...duplicates], interpolated, invalidLines, values }
}
