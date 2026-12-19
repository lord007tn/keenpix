// A baseline records accepted findings per page as hashed fingerprints and
// counts. It never holds URLs, messages, line numbers, or HTML.

const codePattern = /^[a-z][a-z0-9-]{0,63}$/
const fingerprintPattern = /^[0-9a-f]{16}$/
const severities = ['info', 'warning']
const maxCount = 10_000

export const pagePattern = /^[\w ./-]{1,200}$/

export function emptyBaseline() {
  return { pages: {}, version: 1 }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isIssue(issue) {
  return (
    isObject(issue) &&
    codePattern.test(issue.code) &&
    fingerprintPattern.test(issue.fingerprint) &&
    severities.includes(issue.severity) &&
    Number.isInteger(issue.count) &&
    issue.count >= 1 &&
    issue.count <= maxCount
  )
}

/** Returns a clean baseline, or undefined when the value is not one. */
export function readBaseline(value) {
  if (!(isObject(value) && value.version === 1 && isObject(value.pages))) {
    return
  }
  const pages = []
  for (const [page, entry] of Object.entries(value.pages)) {
    if (
      !(
        pagePattern.test(page) &&
        isObject(entry) &&
        Array.isArray(entry.issues) &&
        entry.issues.every(isIssue)
      )
    ) {
      return
    }
    pages.push([
      page,
      {
        issues: entry.issues.map(({ code, count, fingerprint, severity }) => ({
          code,
          count,
          fingerprint,
          severity,
        })),
      },
    ])
  }
  return { pages: Object.fromEntries(pages), version: 1 }
}

function countIssues(findings) {
  const issues = new Map()
  for (const { code, fingerprint, severity } of findings) {
    const issue = issues.get(fingerprint)
    if (issue) {
      issue.count += 1
    } else {
      issues.set(fingerprint, { code, count: 1, fingerprint, severity })
    }
  }
  return [...issues.values()].sort(
    (a, b) =>
      a.code.localeCompare(b.code) ||
      a.fingerprint.localeCompare(b.fingerprint),
  )
}

/** Replaces one page's accepted findings and keeps every other page. */
export function updateBaseline(baseline, page, findings) {
  const pages = { ...baseline.pages, [page]: { issues: countIssues(findings) } }
  return {
    pages: Object.fromEntries(
      Object.keys(pages)
        .sort()
        .map((key) => [key, pages[key]]),
    ),
    version: 1,
  }
}

/**
 * Marks each finding new or recurring. A fingerprint seen n times in the
 * baseline accepts its first n occurrences, so a duplicated problem is new.
 */
export function compareBaseline(baseline, page, findings) {
  const accepted = new Map(
    (baseline.pages[page]?.issues ?? []).map((issue) => [
      issue.fingerprint,
      issue,
    ]),
  )
  const seen = new Map()
  const statuses = findings.map(({ fingerprint, code, severity }) => {
    const prior = accepted.get(fingerprint)
    if (prior?.severity !== severity || prior.code !== code) {
      return 'new'
    }
    const count = (seen.get(fingerprint) ?? 0) + 1
    seen.set(fingerprint, count)
    return count <= prior.count ? 'recurring' : 'new'
  })
  const fixed = [...accepted.values()].flatMap((issue) => {
    const count = issue.count - (seen.get(issue.fingerprint) ?? 0)
    return count > 0 ? [{ ...issue, count }] : []
  })
  const newFindings = findings.filter((_, index) => statuses[index] === 'new')
  return {
    comparison: {
      fixed: fixed.reduce((total, { count }) => total + count, 0),
      fixedIssues: fixed,
      new: newFindings.length,
      newWarnings: newFindings.filter(({ severity }) => severity === 'warning')
        .length,
      page,
      pageInBaseline: Object.hasOwn(baseline.pages, page),
      recurring: findings.length - newFindings.length,
    },
    statuses,
  }
}
