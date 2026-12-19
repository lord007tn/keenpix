# @keenpix/app

## 0.7.2

### Patch Changes

- Show affected images, copyable paths and troubleshooting guidance for a single HTTP error in Analytics. Keep filters available during loading and after errors.
- Wrap long code examples on the changelog page to fit narrow screens.
- Support the optional KEENPIX_QUEUE_PREFIX setting for shared Dragonfly installations. The default queue stays unchanged.
- Updated dependencies
  - @keenpix/docs@0.7.2
  - @keenpix/core@0.7.2
  - @keenpix/transform@0.0.8
  - @keenpix/cache@0.0.8

## 0.7.1

### Patch Changes

- Rank Top images independently by delivered bytes and request count. Keep source hosts separate and preserve the selected metric across project changes.
- Updated dependencies
  - @keenpix/docs@0.7.1
  - @keenpix/core@0.7.1
  - @keenpix/transform@0.0.7
  - @keenpix/cache@0.0.7

## 0.7.0

### Patch Changes

- Updated dependencies
  - @keenpix/core@0.7.0
  - @keenpix/docs@0.7.0
  - @keenpix/transform@0.0.6
  - @keenpix/cache@0.0.6

## 0.6.0

### Minor Changes

- Show separate origin response counts and troubleshooting steps on the dashboard. Open filtered analytics for a status without losing the project or date range.

  Share one delivery count lookup across homepage visits and omit the count if the lookup takes longer than 250 ms.

- Audit mobile and desktop together or import a matching pair of local Lighthouse reports. Retry a failed device independently and download a ranked checklist without sharing image paths or file names.

### Patch Changes

- Updated dependencies
  - @keenpix/docs@0.6.0
  - @keenpix/core@0.6.0
  - @keenpix/transform@0.0.5
  - @keenpix/cache@0.0.5

## 0.5.0

### Minor Changes

- Compare the same detail across an original image and two local encodes in the homepage playground.

### Patch Changes

- Updated dependencies
  - @keenpix/transform@0.0.4
  - @keenpix/docs@0.5.0
  - @keenpix/cache@0.0.4
  - @keenpix/core@0.5.0

## 0.4.0

### Minor Changes

- Add responsive image presets, opt-in browser measurement, demand-based prewarming and image audits. Improve onboarding, first external image measurement and transform memory limits.

### Patch Changes

- Updated dependencies
  - @keenpix/core@0.4.0
  - @keenpix/docs@0.4.0
  - @keenpix/transform@0.0.3
  - @keenpix/cache@0.0.3

## 0.3.3

### Patch Changes

- Restore installable public packages by resolving workspace dependencies before publication.

## 0.3.2

### Patch Changes

- c9de138: Rename the managed delivery edge runtime and align Cloudflare for SaaS provisioning with its single wildcard Worker route.
  - @keenpix/docs@0.3.2
  - @keenpix/core@0.3.2
  - @keenpix/transform@0.0.2
  - @keenpix/cache@0.0.2

## 0.3.1

### Patch Changes

- Updated dependencies [bba4538]
- Updated dependencies
  - @keenpix/core@0.2.0
  - @keenpix/transform@0.0.1
  - @keenpix/cache@0.0.1
