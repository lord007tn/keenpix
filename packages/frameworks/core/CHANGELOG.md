# @keenpix/core

## 0.7.2

### Patch Changes

- Align with the platform release. No changes to runtime behavior.

## 0.7.1

### Patch Changes

- Align with the platform release. No changes to runtime behavior.

## 0.7.0

### Minor Changes

- Opt in to unexpected image movement reports with `onLayoutShift`. Each shift carries one score and the IDs of affected images, with no URLs or element references.
- Enable `includeLcpPhases` to see how much of an image's Largest Contentful Paint came from the document response, loading delay, image load and render delay. Missing or ambiguous timing stays unknown.

## 0.6.0

## 0.5.0

- Align with the framework package family. The public API is unchanged.

## 0.4.0

### Minor Changes

- Add responsive image presets, opt-in browser measurement, demand-based prewarming and image audits. Improve onboarding, first external image measurement and transform memory limits.

## 0.3.3

### Patch Changes

- Restore installable public packages by resolving workspace dependencies before publication.

## 0.3.2

## 0.2.0

### Minor Changes

- bba4538: Add native, documented Keenpix integrations across the supported framework family, including responsive image helpers, platform loaders, plugins, and mobile adapters.

  Normalize path sources and preserve display aspect ratios for responsive transform candidates. The SDK remains independently versioned from the fixed framework package family.

- Add a managed-cloud configuration helper, encode complete source values in transform paths, and support hidden project attribution when signing canonical managed URLs.
