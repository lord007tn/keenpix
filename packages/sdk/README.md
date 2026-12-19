# `@keenpix/sdk`

Server-side TypeScript client for the authenticated Keenpix management API. Use it to automate projects, delivery configuration, allowed domains, and cache prewarming.

```bash
pnpm add @keenpix/sdk
# or npm install @keenpix/sdk
```

```ts
import { createKeenpixClient } from '@keenpix/sdk'

const keenpix = createKeenpixClient({
  apiKey: process.env.KEENPIX_API_KEY!,
  baseUrl: 'https://keenpix.example.com',
})

const projects = await keenpix.listProjects()
const configuration = await keenpix.getConfiguration(projects[0].id)

await keenpix.prewarm(projects[0].id, {
  sources: ['https://assets.example.com/hero.jpg'],
  widths: [640, 1280, 1920],
  formats: ['avif', 'webp'],
})
```

The client exposes:

- `listProjects()`
- `createProject(input)`
- `getProject(projectId)`
- `getConfiguration(projectId)`
- `updateProject(projectId, input)`
- `addDomain(projectId, host)`
- `removeDomain(projectId, host)`
- `prewarm(projectId, input)`

Non-2xx responses throw `KeenpixApiError` with the HTTP `status` and parsed response `body`.

## Demand-based prewarm planner

This is optional. `planPrewarmFromDemand` turns demand counts that you already collected into exact `prewarm` requests. Group the counts by source, width, format, quality, fit and DPR. The function does not make any network requests. Variants with the most requests are kept first, up to `maxVariants`. The planner never builds a cross product of widths and formats, and it never changes values that it cannot warm.

```ts
import { planPrewarmFromDemand, runPrewarmPlan } from '@keenpix/sdk'

const plan = planPrewarmFromDemand({
  demand: [
    { source: 'https://assets.example.com/hero.jpg', width: 1280, format: 'avif', count: 420 },
    { source: 'https://assets.example.com/hero.jpg', width: 640, format: 'webp', quality: 70, count: 95 },
  ],
  maxVariants: 100,
  minCount: 5,
})

console.log(plan.requests, plan.skipped, plan.overBudget) // review before sending

const run = await runPrewarmPlan(keenpix, projectId, plan) // only when you call it
if (run.failed) console.error(run.failed.error, run.remaining)
```

The planner skips rows that the prewarm API cannot warm exactly. It reports each skip by row index and reason, and never includes the URL. For example, it skips a row with an unknown format or fit, a width outside 1–5000, a quality outside 30–100, a DPR outside 1–3, or a relative or non-HTTP source. It also skips sources that contain credentials or signature- or token-style query parameters. `runPrewarmPlan` sends requests one at a time and stops at the first error. Demand counts are never sent.

Full guide: [keenpix.com/docs/frameworks/prewarm-planner](https://keenpix.com/docs/frameworks/prewarm-planner)

Server-side transform signing is available from `@keenpix/sdk/signing`:

```ts
import { signTransformUrl } from '@keenpix/sdk/signing'

const signed = signTransformUrl(
  'https://images.example.com/img?url=https%3A%2F%2Fassets.example.com%2Fhero.jpg&w=auto&dpr=auto',
  secret,
  { expiresAt: Date.now() + 300_000, keyVersion: 3 },
)
```

Never expose the management API key or signing secret to browser or mobile code. Public framework packages only need a delivery base URL and project ID.

Full documentation: [keenpix.com/docs/reference/sdk-package](https://keenpix.com/docs/reference/sdk-package)

MIT licensed.
