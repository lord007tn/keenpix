import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { basename, dirname, join, parse } from 'node:path/posix'
import { detectProject } from './detect-project.mjs'
import { createIntegration, getInstructions } from './integration.mjs'
import { readImageConfig } from './read-image-config.mjs'
import { inspectPath, readProjectFile } from './safe-fs.mjs'
import { scanImages } from './scan-sources.mjs'
import { readState, STATE_PATH } from './state.mjs'

// Git can rewrite line endings on checkout. That is not a user edit.
export const getContentHash = (content) =>
  createHash('sha256').update(content.replaceAll('\r\n', '\n')).digest('hex')

function listRisks(project, config, images) {
  const risks = []
  const add = (applies, code, message) => {
    if (applies) {
      risks.push({ code, message })
    }
  }
  add(
    project.configPath && project.config === undefined,
    'config-unreadable',
    `${project.configPath} is a link, too large or unreadable, so its image settings are unknown.`,
  )
  add(
    project.major === null,
    'unknown-framework-version',
    `The ${project.framework} version is not a plain range. Check that it meets the @keenpix/${project.framework} peer range.`,
  )
  add(
    !images.scan.complete,
    'incomplete-scan',
    'Some files were not scanned, so the usage and origin lists are incomplete.',
  )
  add(
    images.sources.local,
    'local-sources',
    'Relative and public-directory images stay on their current delivery. Managed Keenpix delivery needs absolute URLs.',
  )
  add(
    images.sources.dynamic,
    'dynamic-sources',
    'Some sources are set at runtime. Check their hostnames yourself.',
  )
  add(
    images.privateReferences + config.privateReferences,
    'private-origins',
    'Some image hosts are private, local or IP addresses. Their names are withheld and Keenpix cannot fetch them.',
  )
  add(
    config.wildcards.length,
    'wildcard-origins',
    'The config allows wildcard hosts. Pass each exact hostname you want to use.',
  )
  add(
    images.hasImagePolicy,
    'content-security-policy',
    'An img-src policy was found. Add https://cdn.keenpix.com to it before you use the integration.',
  )
  if (project.framework === 'next') {
    add(
      config.unoptimized,
      'images-unoptimized',
      'images.unoptimized is true, so Next.js ignores every loader and Keenpix receives no requests.',
    )
    add(
      config.customLoader,
      'existing-loader',
      'The config sets an image loader. It stays in use for all images except allowed KeenpixImage sources.',
    )
    add(
      config.qualities,
      'configured-qualities',
      'The config sets images.qualities. A custom loader receives the requested quality directly.',
    )
    add(
      images.legacyFiles,
      'legacy-image',
      'next/legacy/image or next/future/image is in use. KeenpixImage uses the current next/image props and layout.',
    )
  } else {
    add(
      !project.hasNuxtImage,
      'nuxt-image-missing',
      '@nuxt/image is not installed. The provider needs it.',
    )
    add(
      config.keenpixProvider,
      'existing-keenpix-provider',
      'nuxt.config already registers a keenpix provider. Choose one registration before you continue.',
    )
    add(
      images.elements.NuxtPicture,
      'nuxt-picture',
      'NuxtPicture requests fixed formats. Start with NuxtImg, which lets Keenpix negotiate the format.',
    )
  }
  return risks
}

function listConflicts(root, path) {
  const directory = dirname(path)
  const directoryState = inspectPath(root, directory)
  if (directoryState === 'missing') {
    return []
  }
  if (directoryState !== 'directory') {
    return [
      {
        code: 'unsafe-path',
        message: `${directory} passes through a link or a file. Nothing is written there.`,
      },
    ]
  }
  // keenpix.js beside keenpix.ts would change what existing imports resolve to.
  const stem = parse(basename(path)).name.toLowerCase()
  return readdirSync(resolve(root, directory))
    .filter((name) => name.split('.', 1)[0].toLowerCase() === stem)
    .map((name) => ({
      code: 'existing-file',
      message: `${join(directory, name)} already exists and is left unchanged.`,
    }))
}

/** Builds the full report without writing. Apply uses the same plan. */
export function createPlan(root, options) {
  const project = detectProject(root, options)
  const images = scanImages(root, project.framework)
  const config = readImageConfig(project)
  const missingInput = [
    ...(options.projectId ? [] : ['--project-id']),
    ...(options.allowedHosts.length ? [] : ['--allow-host']),
  ]
  const file = missingInput.length
    ? undefined
    : createIntegration(project, options)

  let status = missingInput.length ? 'needs-input' : 'ready'
  let conflicts = []
  if (inspectPath(root, STATE_PATH) !== 'missing') {
    const applied = readState(root).file
    const current = readProjectFile(root, applied.path)
    if (
      file?.path === applied.path &&
      getContentHash(file.content) === applied.sha256 &&
      current !== undefined &&
      getContentHash(current) === applied.sha256
    ) {
      status = 'already-applied'
    } else if (file) {
      conflicts = [
        {
          code: 'already-initialized',
          message: `${STATE_PATH} records a different run. Run undo before you apply new options.`,
        },
      ]
    }
  } else if (file) {
    conflicts = listConflicts(root, file.path)
  }
  if (conflicts.length) {
    status = 'conflict'
  }

  const hostnames = [
    ...new Set([...images.hostnames.keys(), ...config.hostnames]),
  ]
  return {
    status,
    framework: {
      name: project.framework,
      major: project.major,
      ...(project.framework === 'nuxt'
        ? { nuxtImageMajor: project.nuxtImageMajor }
        : {}),
    },
    usage: {
      elements: images.elements,
      sources: images.sources,
      scannedFiles: images.scan.files,
      skippedFiles: images.scan.skippedFiles,
    },
    origins: hostnames.sort().map((hostname) => ({
      hostname,
      references: images.hostnames.get(hostname) ?? 0,
      inConfig: config.hostnames.includes(hostname),
    })),
    configuration: {
      file: project.configPath ?? null,
      packageInstalled: project.packageInstalled,
      wildcards: config.wildcards,
      ...(project.framework === 'next'
        ? {
            customLoader: config.customLoader,
            qualities: config.qualities,
            unoptimized: config.unoptimized,
          }
        : {
            defaultProvider: config.defaultProvider,
            keenpixProvider: config.keenpixProvider,
          }),
    },
    risks: listRisks(project, config, images),
    conflicts,
    missingInput,
    files: file ? [file] : [],
    instructions: getInstructions(project, options.allowedHosts),
  }
}
