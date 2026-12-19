import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { applyPlan } from './changes.mjs'

const leakPattern = /secret|token|10\.1\.2\.3|dependency/
const cliPath = fileURLToPath(new URL('./cli.mjs', import.meta.url))
const projectId = 'project_123'
const host = 'assets.example.com'
const options = ['--project-id', projectId, '--allow-host', host]
const statePath = '.keenpix/init.json'
const nextFile = 'components/keenpix-image.tsx'
const nuxtFile = 'providers/keenpix.ts'
const nextApp = {
  'package.json': JSON.stringify({
    dependencies: { next: '^16.0.0' },
    packageManager: 'pnpm@12.0.0',
  }),
  'tsconfig.json': '{}',
}
const nuxtApp = {
  'package.json': JSON.stringify({
    dependencies: { '@nuxt/image': '^2.0.0', nuxt: '^4.0.0' },
  }),
}

// Generated files run against the real adapter sources. Only framework
// runtimes are replaced.
const adapter = (name) =>
  new URL(`../../packages/frameworks/${name}/src/index.ts`, import.meta.url)
    .href
const modules = {
  '@keenpix/core': adapter('core'),
  '@keenpix/next': adapter('next'),
  '@keenpix/nuxt': adapter('nuxt'),
  // Re-exported by the Nuxt adapter but unused here. It needs the vue package.
  '@keenpix/vue': 'data:text/javascript,',
  '@nuxt/image/runtime':
    'data:text/javascript,export const defineProvider = (provider) => () => provider',
  'next/image': 'data:text/javascript,export default "Image"',
}
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(modules[specifier] ?? specifier, context),
})

function createFixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'keenpix-init-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

function runInit(root, ...args) {
  const result = spawnSync(
    process.execPath,
    [cliPath, ...args, '--cwd', root, '--format', 'json'],
    { encoding: 'utf8' },
  )
  assert.equal(result.stderr, '')
  return { exitCode: result.status, ...JSON.parse(result.stdout) }
}

const snapshot = (root) =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isSymbolicLink())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name)
        return [path, entry.isFile() ? readFileSync(path, 'utf8') : 'directory']
      }),
  )
const codes = (items) => items.map(({ code }) => code)

test('previews by default without writing, then applies and undoes exactly', (t) => {
  for (const [files, path] of [
    [nextApp, nextFile],
    [nuxtApp, nuxtFile],
  ]) {
    const root = createFixture(t, files)
    const before = snapshot(root)

    const preview = runInit(root, ...options)
    assert.equal(preview.command, 'preview')
    assert.equal(preview.status, 'ready')
    assert.equal(preview.files[0].path, path)
    assert.deepEqual(snapshot(root), before)

    const applied = runInit(root, 'apply', ...options)
    assert.equal(applied.status, 'applied')
    assert.equal(applied.exitCode, 0)
    assert.equal(
      readFileSync(join(root, path), 'utf8'),
      preview.files[0].content,
    )
    for (const [existing, content] of Object.entries(before)) {
      assert.equal(snapshot(root)[existing], content)
    }
    assert.equal(runInit(root, 'apply', ...options).status, 'already-applied')

    const undone = runInit(root, 'undo')
    assert.equal(undone.status, 'undone')
    assert.deepEqual(undone.removed, [path, statePath])
    assert.deepEqual(snapshot(root), before)
    assert.equal(runInit(root, 'undo').status, 'nothing-to-undo')
  }
})

test('reports usage and public hostnames without leaking URLs', (t) => {
  const root = createFixture(t, {
    ...nextApp,
    '.env': 'SECRET=https://env-secret.example.com/a.png',
    'app/page.tsx': `import Photo from 'next/image'
      const other = "https://cdn.example.net/gallery/a.webp?token=secret-token"
      export default () => <>
        <Photo src="https://user:secret-pass@assets.example.com/secret-path?sig=1" onLoad={() => {}} />
        <Photo src="/hero.jpg" />
        <Photo src={hero} />
        <Photo src={\`https://\${bucket}/a.png\`} />
        <img src="http://10.1.2.3/secret.png" />
        <img src="https://minio.secret-corp.internal/a.png" />
        <a href="https://docs.example.org/page">Docs</a>
      </>`,
    'next.config.ts': `export default {
      // images: { unoptimized: true }
      images: {
        qualities: [75],
        remotePatterns: [
          new URL('https://photos.example.com/**'),
          { protocol: 'https', hostname: '**.example.org' },
          { hostname: 'secret-host' },
        ],
      },
      headers: "img-src 'self'",
    }`,
    'node_modules/pkg/index.js': '"https://dependency.example.com/a.png"',
  })
  const report = runInit(root)

  assert.equal(report.exitCode, 0)
  assert.equal(report.status, 'needs-input')
  assert.deepEqual(report.missingInput, ['--project-id', '--allow-host'])
  assert.deepEqual(report.usage.elements, { img: 2, 'next/image': 4 })
  assert.deepEqual(report.usage.sources, { dynamic: 1, local: 1, remote: 4 })
  assert.deepEqual(report.origins, [
    { hostname: 'assets.example.com', references: 1, inConfig: false },
    { hostname: 'cdn.example.net', references: 1, inConfig: false },
    { hostname: 'photos.example.com', references: 0, inConfig: true },
  ])
  assert.deepEqual(report.configuration.wildcards, ['**.example.org'])
  assert.equal(report.configuration.unoptimized, false)
  assert.deepEqual(codes(report.risks), [
    'local-sources',
    'dynamic-sources',
    'private-origins',
    'wildcard-origins',
    'content-security-policy',
    'configured-qualities',
  ])
  assert.doesNotMatch(JSON.stringify(report), leakPattern)
})

test('flags configuration that changes how the integration behaves', (t) => {
  const next = createFixture(t, {
    ...nextApp,
    'next.config.js':
      "module.exports = { images: { loader: 'custom', loaderFile: './x.js', unoptimized: true } }",
    'pages/index.jsx': "import Image from 'next/legacy/image'",
  })
  assert.deepEqual(codes(runInit(next).risks), [
    'images-unoptimized',
    'existing-loader',
    'legacy-image',
  ])

  const nuxt = createFixture(t, {
    'app/app.vue':
      '<template><NuxtImg src="https://assets.example.com/a" /><nuxt-picture :src="hero" /></template>',
    'nuxt.config.ts': `export default defineNuxtConfig({
      image: {
        providers: { keenpix: { provider: '~/mine' } },
        domains: ['assets.example.com'],
        provider: 'cloudinary',
      },
    })`,
    'package.json': JSON.stringify({ devDependencies: { nuxt: 'latest' } }),
  })
  const report = runInit(nuxt)
  assert.equal(report.configuration.defaultProvider, 'cloudinary')
  assert.deepEqual(report.usage.elements, { NuxtImg: 1, NuxtPicture: 1 })
  assert.deepEqual(codes(report.risks), [
    'unknown-framework-version',
    'dynamic-sources',
    'nuxt-image-missing',
    'existing-keenpix-provider',
    'nuxt-picture',
  ])
})

test('generated Next.js component only routes allowed absolute sources', async (t) => {
  const root = createFixture(t, nextApp)
  runInit(root, 'apply', ...options)
  // Node strips types but not JSX, so each element becomes its props.
  const source = readFileSync(join(root, nextFile), 'utf8')
    .replace(
      '<Image {...props} loader={keenpixLoader} />',
      '{ ...props, loader: keenpixLoader }',
    )
    .replace('<Image {...props} />', 'props')
  const modulePath = join(root, 'component.ts')
  writeFileSync(modulePath, source)
  const { KeenpixImage } = await import(pathToFileURL(modulePath).href)

  const src = `https://${host}/hero.jpg`
  const { loader } = KeenpixImage({ src })
  assert.equal(
    loader({ quality: 75, src, width: 828 }),
    `https://cdn.keenpix.com/p/${projectId}/img/${encodeURIComponent(src)}?q=75&w=828`,
  )
  for (const other of [
    '/hero.jpg',
    `//${host}/hero.jpg`,
    'https://other.example.com/a.jpg',
    `https://${host}.evil.example/a.jpg`,
    `https://user:pass@${host}/a.jpg`,
    { height: 1, src: '/static.png', width: 1 },
  ]) {
    assert.deepEqual(KeenpixImage({ src: other }), { src: other })
  }
})

test('generated Nuxt providers work with Nuxt Image v2 and v1', async (t) => {
  for (const major of [2, 1]) {
    const root = createFixture(t, {
      'package.json': JSON.stringify({
        dependencies: { '@nuxt/image': `^${major}.0.0`, nuxt: '^4.0.0' },
      }),
    })
    runInit(root, 'apply', ...options)
    const module = await import(pathToFileURL(join(root, nuxtFile)).href)
    const { getImage } = major === 2 ? module.default() : module

    const src = `https://${host}/hero.jpg`
    assert.deepEqual(getImage(src, { modifiers: { width: 800 } }), {
      url: `https://cdn.keenpix.com/p/${projectId}/img/${encodeURIComponent(src)}?w=800`,
    })
    assert.deepEqual(getImage('/hero.jpg', {}), { url: '/hero.jpg' })
  }
})

test('picks the file location from the project layout', (t) => {
  const root = createFixture(t, {
    'package.json': nextApp['package.json'],
    'src/app/page.jsx': '',
  })
  const { files } = runInit(root, ...options)
  assert.equal(files[0].path, 'src/components/keenpix-image.jsx')
  assert.equal(files[0].content.includes('ImageProps'), false)
})

test('never overwrites or shadows existing files', (t) => {
  for (const existing of [
    nextFile,
    'components/keenpix-image.js',
    'components/Keenpix-Image/index.tsx',
  ]) {
    const root = createFixture(t, { ...nextApp, [existing]: 'user work' })
    const before = snapshot(root)
    const report = runInit(root, 'apply', ...options)
    assert.equal(report.exitCode, 1)
    assert.equal(report.status, 'conflict')
    assert.deepEqual(codes(report.conflicts), ['existing-file'])
    assert.deepEqual(snapshot(root), before)
  }

  const root = createFixture(t, nextApp)
  runInit(root, 'apply', ...options)
  const before = snapshot(root)
  const changed = runInit(root, 'apply', ...options, '--allow-host', 'b.dev')
  assert.deepEqual(codes(changed.conflicts), ['already-initialized'])
  assert.deepEqual(snapshot(root), before)
})

test('a file created between planning and writing survives', (t) => {
  const root = createFixture(t, { ...nextApp, [nextFile]: 'user work' })
  const before = snapshot(root)
  assert.throws(
    () =>
      applyPlan(root, { files: [{ content: 'generated', path: nextFile }] }),
    { code: 'write-failed' },
  )
  assert.deepEqual(snapshot(root), before)
})

test('apply needs explicit inputs', (t) => {
  const root = createFixture(t, nextApp)
  const before = snapshot(root)
  const report = runInit(root, 'apply', '--project-id', projectId)
  assert.equal(report.exitCode, 1)
  assert.deepEqual(report.missingInput, ['--allow-host'])
  assert.deepEqual(snapshot(root), before)
})

test('undo keeps edited files, used files and neighbouring work', (t) => {
  const root = createFixture(t, nextApp)
  runInit(root, 'apply', ...options)
  const path = join(root, nextFile)
  const content = readFileSync(path, 'utf8')
  appendFileSync(path, '// mine\n')
  writeFileSync(
    join(root, 'page.tsx'),
    "import { KeenpixImage } from '@/components/keenpix-image'",
  )
  const before = snapshot(root)
  const blocked = runInit(root, 'undo')
  assert.equal(blocked.exitCode, 1)
  assert.deepEqual(codes(blocked.conflicts), ['modified-file', 'file-in-use'])
  assert.deepEqual(snapshot(root), before)

  // A checkout that only changes line endings is not an edit.
  writeFileSync(path, content.replaceAll('\n', '\r\n'))
  rmSync(join(root, 'page.tsx'))
  writeFileSync(join(root, 'components/button.tsx'), 'user work')
  assert.equal(runInit(root, 'undo').status, 'undone')
  assert.deepEqual(readdirSync(join(root, 'components')), ['button.tsx'])
  assert.equal(existsSync(join(root, '.keenpix')), false)

  const nuxt = createFixture(t, nuxtApp)
  runInit(nuxt, 'apply', ...options)
  writeFileSync(
    join(nuxt, 'nuxt.config.ts'),
    "export default { image: { providers: { keenpix: { provider: '~~/providers/keenpix' } } } }",
  )
  assert.deepEqual(codes(runInit(nuxt, 'undo').conflicts), ['file-in-use'])
})

test('undo preserves the integration when it cannot check all references', (t) => {
  const root = createFixture(t, nextApp)
  runInit(root, 'apply', ...options)
  writeFileSync(join(root, 'page.tsx'), ' '.repeat(1_000_001))
  const before = snapshot(root)
  const result = runInit(root, 'undo')
  assert.equal(result.exitCode, 1)
  assert.deepEqual(codes(result.conflicts), ['incomplete-scan'])
  assert.deepEqual(snapshot(root), before)
})

test('undo rejects a state file that names other paths', (t) => {
  const sha256 = '0'.repeat(64)
  for (const state of [
    { createdDirectories: [], file: { path: '../victim', sha256 } },
    { createdDirectories: [], file: { path: 'package.json', sha256 } },
    { createdDirectories: ['app'], file: { path: nextFile, sha256 } },
  ]) {
    const root = createFixture(t, {
      ...nextApp,
      [statePath]: JSON.stringify({ schemaVersion: 1, ...state }),
    })
    const before = snapshot(root)
    const report = runInit(root, 'undo')
    assert.equal(report.exitCode, 2)
    assert.equal(report.error.code, 'invalid-state')
    assert.deepEqual(snapshot(root), before)
  }
})

test('does not read or write through directory links', (t) => {
  const outside = createFixture(t, {
    'page.tsx': '<img src="https://outside.example.com/a.png" />',
  })
  const outsideBefore = snapshot(outside)

  // Junctions need no elevated rights on Windows.
  const linked = createFixture(t, nextApp)
  symlinkSync(outside, join(linked, 'components'), 'junction')
  const report = runInit(linked, 'apply', ...options)
  assert.deepEqual(codes(report.conflicts), ['unsafe-path'])
  assert.deepEqual(report.origins, [])

  const linkedState = createFixture(t, nextApp)
  symlinkSync(outside, join(linkedState, '.keenpix'), 'junction')
  assert.equal(
    runInit(linkedState, 'apply', ...options).error.code,
    'invalid-state',
  )

  const swapped = createFixture(t, nextApp)
  runInit(swapped, 'apply', ...options)
  const content = readFileSync(join(swapped, nextFile), 'utf8')
  rmSync(join(swapped, 'components'), { recursive: true })
  symlinkSync(outside, join(swapped, 'components'), 'junction')
  writeFileSync(join(outside, 'keenpix-image.tsx'), content)
  assert.deepEqual(codes(runInit(swapped, 'undo').conflicts), ['modified-file'])
  assert.equal(existsSync(join(outside, 'keenpix-image.tsx')), true)

  rmSync(join(outside, 'keenpix-image.tsx'))
  assert.deepEqual(snapshot(outside), outsideBefore)
})

test('rejects unsafe ids, hosts and unsupported projects', (t) => {
  const root = createFixture(t, nextApp)
  for (const id of [
    '',
    'short',
    'YOUR_PROJECT_ID',
    "abcdefgh'+x",
    'kp_internal_key',
  ]) {
    assert.equal(
      runInit(root, `--project-id=${id}`).error.code,
      'invalid-project-id',
    )
  }
  for (const value of [
    'https://assets.example.com',
    '*.example.com',
    '127.0.0.1',
    'localhost',
    'db.internal',
    "a.com'",
  ]) {
    assert.equal(
      runInit(root, `--allow-host=${value}`).error.code,
      'invalid-host',
    )
  }
  assert.equal(runInit(root, '--nope').error.code, 'invalid-arguments')

  for (const [dependencies, code, ...args] of [
    [{ react: '19' }, 'unsupported-framework'],
    [{ next: '12.3.0' }, 'unsupported-version'],
    [{ next: '16', nuxt: '4' }, 'ambiguous-framework'],
    [{ next: '16' }, 'framework-mismatch', '--framework', 'nuxt'],
    [
      { '@nuxt/image': 'catalog:', nuxt: '4' },
      'unknown-nuxt-image-version',
      ...options,
    ],
  ]) {
    const project = createFixture(t, {
      'package.json': JSON.stringify({ dependencies }),
    })
    const report = runInit(project, ...args)
    assert.equal(report.exitCode, 2)
    assert.equal(report.error.code, code)
  }
})

test('human output shows the plan and next steps', (t) => {
  const root = createFixture(t, nextApp)
  const { stdout, status } = spawnSync(
    process.execPath,
    [cliPath, ...options, '--cwd', root],
    { encoding: 'utf8' },
  )
  assert.equal(status, 0)
  for (const text of [
    `Will create: ${nextFile}`,
    'pnpm add @keenpix/next',
    'Nothing was written',
  ]) {
    assert.ok(stdout.includes(text))
  }
})
