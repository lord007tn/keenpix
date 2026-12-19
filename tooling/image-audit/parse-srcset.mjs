const separatorPattern = /[\s,]/
const whitespacePattern = /\s/
const trailingCommaPattern = /,+$/
const widthPattern = /^[1-9]\d*w$/
const heightPattern = /^[1-9]\d*h$/
const densityPattern = /^\d*\.?\d+(?:e[+-]?\d+)?x$/i

// Follows the HTML srcset algorithm. Keenpix source URLs may contain commas,
// so splitting the attribute on commas would corrupt them.
export function parseSrcset(value) {
  const candidates = []
  let invalidCount = 0
  let position = 0
  while (position < value.length) {
    while (position < value.length && separatorPattern.test(value[position])) {
      position += 1
    }
    const urlStart = position
    while (
      position < value.length &&
      !whitespacePattern.test(value[position])
    ) {
      position += 1
    }
    const rawUrl = value.slice(urlStart, position)
    if (!rawUrl) {
      break
    }
    const url = rawUrl.replace(trailingCommaPattern, '')
    let descriptors = []
    if (url === rawUrl) {
      const descriptorStart = position
      let depth = 0
      while (
        position < value.length &&
        (depth > 0 || value[position] !== ',')
      ) {
        if (value[position] === '(') {
          depth += 1
        } else if (value[position] === ')') {
          depth = Math.max(0, depth - 1)
        }
        position += 1
      }
      descriptors = value
        .slice(descriptorStart, position)
        .split(whitespacePattern)
        .filter(Boolean)
    }
    const width = descriptors.find((item) => widthPattern.test(item))
    const height = descriptors.find((item) => heightPattern.test(item))
    const density = descriptors.find((item) => densityPattern.test(item))
    const recognized = [width, height, density].filter(Boolean).length
    if (
      recognized !== descriptors.length ||
      (density && recognized > 1) ||
      (height && !width)
    ) {
      invalidCount += 1
    } else {
      candidates.push(
        width
          ? { url, width: Number.parseInt(width, 10) }
          : { url, density: density ? Number.parseFloat(density) : 1 },
      )
    }
  }
  return { candidates, invalidCount }
}
