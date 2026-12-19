import { isPublicHostname } from './validate.mjs'

const HOSTNAME_RE = /\bhostname\s*:\s*["'`]([^"'`]+)["'`]/g
const PATTERN_URL_RE = /\bnew\s+URL\(\s*["'`](https?:\/\/[^"'`]+)["'`]/g
const REMOTE_PATTERNS_RE = /\bremotePatterns\s*:/
const DOMAINS_RE = /\bdomains\s*:\s*\[([^\]{]*)\]/g
const STRING_RE = /["'`]([^"'`]+)["'`]/g
const WILDCARD_PREFIX_RE = /^\*{1,2}\./
const UNOPTIMIZED_RE = /\bunoptimized\s*:\s*true\b/
const QUALITIES_RE = /\bqualities\s*:/
const LOADER_RE = /\b(?:loaderFile|loader)\s*:/
const PROVIDER_RE = /\bprovider\s*:\s*["'`]([\w-]+)["'`]/
const IMAGE_BLOCK_RE = /\bimage\s*:\s*\{/
const PROVIDERS_RE = /\bproviders\s*:\s*\{/
const KEENPIX_PROVIDER_RE = /\bkeenpix["']?\s*:/

/** Returns the text inside the braces that `opening` ends on. */
function getBlock(text, opening) {
  const match = opening.exec(text)
  if (!match) {
    return ''
  }
  const start = match.index + match[0].length
  let depth = 1
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === '{') {
      depth += 1
    } else if (text[index] === '}') {
      depth -= 1
    }
    if (depth === 0) {
      return text.slice(start, index)
    }
  }
  return text.slice(start)
}

/** Reads literal settings as text. The config file is never executed. */
export function readImageConfig({ config = '', framework }) {
  const candidates = [...config.matchAll(DOMAINS_RE)].flatMap((match) =>
    [...match[1].matchAll(STRING_RE)].map((string) => string[1]),
  )
  if (framework === 'next' && REMOTE_PATTERNS_RE.test(config)) {
    candidates.push(
      ...[...config.matchAll(HOSTNAME_RE)].map(([, host]) => host),
    )
    for (const [, url] of config.matchAll(PATTERN_URL_RE)) {
      try {
        candidates.push(new URL(url).hostname)
      } catch {
        // Not a literal hostname.
      }
    }
  }
  const hostnames = candidates.map((host) => host.toLowerCase())
  const wildcards = hostnames.filter((host) => WILDCARD_PREFIX_RE.test(host))
  const imageBlock =
    framework === 'nuxt' ? getBlock(config, IMAGE_BLOCK_RE) : ''
  const providersBlock = getBlock(imageBlock, PROVIDERS_RE)

  return {
    hostnames: [...new Set(hostnames.filter(isPublicHostname))],
    privateReferences: hostnames.filter(
      (host) => !(isPublicHostname(host) || WILDCARD_PREFIX_RE.test(host)),
    ).length,
    wildcards: [
      ...new Set(
        wildcards.filter((host) =>
          isPublicHostname(host.replace(WILDCARD_PREFIX_RE, '')),
        ),
      ),
    ],
    ...(framework === 'next'
      ? {
          customLoader: LOADER_RE.test(config),
          qualities: QUALITIES_RE.test(config),
          unoptimized: UNOPTIMIZED_RE.test(config),
        }
      : {
          defaultProvider:
            PROVIDER_RE.exec(imageBlock.replace(providersBlock, ''))?.[1] ??
            null,
          keenpixProvider: KEENPIX_PROVIDER_RE.test(providersBlock),
        }),
  }
}
