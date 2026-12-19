import { InitError } from './errors.mjs'

const JSX_EXTENSION_RE = /\.[jt]sx$/
const HEADER = `// Created by the Keenpix init tool. Only images that use this file are affected.
// Undo refuses to delete this file after you edit it.`

// The allowlist holds whole hostnames. Other sources keep their current delivery.
const getAllowedSourceCheck = (
  allowedHosts,
  parameter,
) => `const allowedHosts = [
${allowedHosts.map((host) => `  '${host}',`).join('\n')}
]

function isAllowedSource(${parameter}) {
  if (typeof src !== 'string' || !/^https?:\\/\\//i.test(src)) {
    return false
  }
  try {
    const url = new URL(src)
    return !(url.username || url.password) && allowedHosts.includes(url.hostname)
  } catch {
    return false
  }
}`

function getNextContent({ allowedHosts, projectId, typescript }) {
  return `'use client'

${HEADER}
import { createManagedKeenpixConfig, createNextLoader } from '@keenpix/next'
import Image from 'next/image'
${typescript ? "import type { ImageProps } from 'next/image'\n" : ''}
const keenpixLoader = createNextLoader(
  createManagedKeenpixConfig('${projectId}'),
)

${getAllowedSourceCheck(allowedHosts, typescript ? "src: ImageProps['src']" : 'src')}

export function KeenpixImage(props${typescript ? ': ImageProps' : ''}) {
  return isAllowedSource(props.src) ? (
    <Image {...props} loader={keenpixLoader} />
  ) : (
    <Image {...props} />
  )
}
`
}

function getNuxtContent({ allowedHosts, nuxtImageMajor, projectId }) {
  const usesDefineProvider = nuxtImageMajor >= 2
  return `${HEADER}
import { createManagedKeenpixConfig, createNuxtImageProvider } from '@keenpix/nuxt'
${usesDefineProvider ? "import { defineProvider } from '@nuxt/image/runtime'\n" : ''}
const managed = createManagedKeenpixConfig('${projectId}')
const keenpix = createNuxtImageProvider({
  baseURL: managed.baseUrl,
  projectId: managed.projectId,
  projectInPath: managed.projectInPath,
})

${getAllowedSourceCheck(allowedHosts, 'src: string')}

${usesDefineProvider ? '' : 'export '}const getImage: typeof keenpix.getImage = (src, options) =>
  isAllowedSource(src) ? keenpix.getImage(src, options) : { url: src }
${usesDefineProvider ? '\nexport default defineProvider({ getImage })\n' : ''}`
}

export function getIntegrationPath(project) {
  if (project.framework === 'nuxt') {
    // A root-level path never changes how Nuxt 4 picks between app/ and the root.
    return 'providers/keenpix.ts'
  }
  return `${project.usesSrcDirectory ? 'src/' : ''}components/keenpix-image.${project.typescript ? 'tsx' : 'jsx'}`
}

export function createIntegration(project, { allowedHosts, projectId }) {
  if (project.framework === 'nuxt' && project.nuxtImageMajor === null) {
    throw new InitError(
      'unknown-nuxt-image-version',
      'The @nuxt/image version is not a plain range. Pass its major with --nuxt-image-major 1 or 2.',
    )
  }
  return {
    content:
      project.framework === 'next'
        ? getNextContent({ ...project, allowedHosts, projectId })
        : getNuxtContent({ ...project, allowedHosts, projectId }),
    path: getIntegrationPath(project),
  }
}

export function getInstructions(project, allowedHosts) {
  const { framework, hasNuxtImage, packageInstalled, packageManager } = project
  const source = `https://${allowedHosts[0] ?? 'images.example.com'}/hero.jpg`
  const packages = [
    ...(packageInstalled ? [] : [`@keenpix/${framework}`]),
    ...(framework === 'nuxt' && !hasNuxtImage ? ['@nuxt/image'] : []),
  ]
  const instructions = [
    {
      title:
        'In Keenpix, open Settings > Security > Allowed hosts and add each source hostname.',
      code: allowedHosts.join('\n') || undefined,
    },
  ]
  if (packages.length) {
    instructions.push({
      title: 'Install the packages before you import the generated file.',
      code: `${packageManager} ${packageManager === 'npm' ? 'install' : 'add'} ${packages.join(' ')}`,
    })
  }
  if (framework === 'next') {
    instructions.push({
      title:
        'Change one image to KeenpixImage. Adjust the import path to your file. Leave next.config unchanged.',
      code: `import { KeenpixImage } from './${getIntegrationPath(project).replace(JSX_EXTENSION_RE, '')}'

<KeenpixImage
  src="${source}"
  width={1200}
  height={800}
  sizes="(max-width: 768px) 100vw, 50vw"
  alt="A mountain at sunrise"
/>`,
    })
  } else {
    instructions.push(
      {
        title:
          'Merge this provider into nuxt.config. Do not set image.provider, so other images keep their current provider.',
        code: `export default defineNuxtConfig({
  modules: ['@nuxt/image'],
  image: {
    providers: {
      keenpix: { provider: '~~/providers/keenpix' },
    },
  },
})`,
      },
      {
        title: 'Select the provider on one image.',
        code: `<NuxtImg
  provider="keenpix"
  src="${source}"
  width="1200"
  height="800"
  sizes="sm:100vw lg:600px"
  alt="A mountain at sunrise"
/>`,
      },
    )
  }
  instructions.push({
    title:
      'Check that the rendered srcset uses cdn.keenpix.com and that each URL returns 200 before you change more images.',
  })
  return instructions
}
