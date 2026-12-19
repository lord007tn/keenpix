# @keenpix/core

Framework-agnostic URL and responsive-image primitives for Keenpix.

```ts
import { createKeenpix, createManagedKeenpixConfig } from '@keenpix/core'

const images = createKeenpix(createManagedKeenpixConfig('project-id'))

images.url('https://cdn.example.com/hero.jpg', { width: 1200 })
```

Managed URLs use `https://cdn.keenpix.com/p/<project>/img/<encoded-source>`.
For self-hosting, pass your own `baseUrl` and `projectId` instead.

All framework adapters inherit automatic responsive Client Hint modes:

```ts
images.url('https://cdn.example.com/hero.jpg', {
  width: 'auto',
  dpr: 'auto',
})
```

HMAC secrets stay out of frontend packages. Sign generated URLs in trusted
server or build code with `@keenpix/sdk/signing`. Project watermark overlays are
applied by the delivery service and require no framework-specific configuration.

## Monitor images in the browser

`@keenpix/core/monitor` measures images on the current page and passes reports to
your callback. It is off until you call it. It makes no network requests, stores
nothing, and does not include URLs in its reports.

```ts
import { startImageMonitor } from '@keenpix/core/monitor'

// Call this only after the visitor agrees to performance measurement.
const stop = startImageMonitor({
  onReport: (report) => console.log(report),
})

// Call this when the visitor withdraws consent or the view unmounts.
stop()
```

Reports have one of three types:

- `load`: request time, selected `srcset` candidate, rendered size, and whether the
  image is oversized.
- `error`: an image that failed to load, with the selected candidate.
- `lcp`: the page's Largest Contentful Paint, when it is a monitored image and the
  browser supports the measurement. It is reported when the page is hidden.

To learn which images moved unexpectedly, pass an optional `onLayoutShift`
callback alongside `onReport`. Each event includes one score and the images
that moved. The browser can identify affected images without knowing what
caused the movement.

Set `includeLcpPhases: true` to break the final image LCP into document
response time, delay before loading the image, resource load time and delay
before paint. If the monitor cannot match one reliable timing record, it
keeps the overall LCP and returns `phases: null`.

Set `selector` to monitor fewer images, such as `img[data-keenpix-label]`. A
`data-keenpix-label="product-hero"` attribute adds a name to the report. Do not put
user data in labels.

The function is safe to call during server rendering, where it does nothing. See the
[image monitor guide](https://keenpix.com/docs/frameworks/image-monitor) for all
fields and limits.
