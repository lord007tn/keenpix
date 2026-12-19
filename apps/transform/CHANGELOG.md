# @keenpix/transform-app

## 0.7.2

### Patch Changes

- Share concurrent source and watermark downloads across variants in one project. Keep separate cache entries and expose download joins on the health endpoint.
- Updated dependencies
  - @keenpix/transform@0.0.8
  - @keenpix/cache@0.0.8

## 0.7.1

### Patch Changes

- Allow up to 64 live variants to wait for the existing eight slots. Skip expired waits at handoff and report queue pressure through the private health endpoint.
- Updated dependencies
  - @keenpix/transform@0.0.7
  - @keenpix/cache@0.0.7

## 0.7.0

### Patch Changes

- @keenpix/transform@0.0.6
- @keenpix/cache@0.0.6

## 0.6.0

### Patch Changes

- Let waiting image requests start during small cache writes while keeping eight concurrent renders and bounding extra output buffers to 4 MiB. Busy image responses explicitly disable caching.
  - @keenpix/transform@0.0.5
  - @keenpix/cache@0.0.5

## 0.5.0

### Patch Changes

- 29b23c7: Allow short bursts of image requests to wait for a free transform slot. Return a retryable busy response to prewarm workers when capacity is full.
- 89c82e0: Allow operators to lower AVIF encoding effort on constrained transform servers. The default remains 3. Existing cached images stay valid until refresh.
- f3c1af5: Limit prewarming and stale refreshes together to four of the eight slots per process, leaving at least four for live traffic.
- Updated dependencies [89c82e0]
  - @keenpix/transform@0.0.4
  - @keenpix/cache@0.0.4

## 0.4.0

### Minor Changes

- Add responsive image presets, opt-in browser measurement, demand-based prewarming and image audits. Improve onboarding, first external image measurement and transform memory limits.

### Patch Changes

- @keenpix/transform@0.0.3
- @keenpix/cache@0.0.3

## 0.3.3

### Patch Changes

- Restore installable public packages by resolving workspace dependencies before publication.

## 0.3.2

### Patch Changes

- @keenpix/transform@0.0.2
- @keenpix/cache@0.0.2

## 0.3.1

### Patch Changes

- @keenpix/transform@0.0.1
- @keenpix/cache@0.0.1
