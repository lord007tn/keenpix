# @keenpix/docs

## 0.7.2

### Patch Changes

- Explain how to investigate affected images, measure shared downloads and configure a dedicated prewarm queue on Dragonfly.

## 0.7.1

### Patch Changes

- Explain how hourly PostgreSQL buckets affect the 24h view and how to diagnose full transform queues and expired waits.

## 0.7.0

### Minor Changes

- Opt in to unexpected image movement reports with `onLayoutShift`. Each shift carries one score and the IDs of affected images, with no URLs or element references.
- Enable `includeLcpPhases` to see how much of an image's Largest Contentful Paint came from the document response, loading delay, image load and render delay. Missing or ambiguous timing stays unknown.

## 0.6.0

### Minor Changes

- Compare two saved Lighthouse or PageSpeed reports offline and set CI limits for increases in estimated image waste and lab LCP.

### Patch Changes

- Explain the limits on concurrent rendering, cache writes and waiting requests.

## 0.5.0

### Minor Changes

- Document reversible Next.js and Nuxt setup, CI image baselines, AVIF encoder effort and local self-hosting checks.

## 0.4.0

### Minor Changes

- Add responsive image presets, opt-in browser measurement, demand-based prewarming and image audits. Improve onboarding, first external image measurement and transform memory limits.

## 0.3.3

### Patch Changes

- Restore installable public packages by resolving workspace dependencies before publication.

## 0.3.2
