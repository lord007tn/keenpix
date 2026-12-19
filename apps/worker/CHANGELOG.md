# @keenpix/worker

## 0.7.2

### Patch Changes

- Support the optional KEENPIX_QUEUE_PREFIX setting for shared Dragonfly installations. The default queue stays unchanged.

## 0.7.1

### Patch Changes

- Align with the platform release. No changes to runtime behavior.

## 0.7.0

- Align with the platform release. No changes to runtime behavior.

## 0.6.0

## 0.5.0

### Patch Changes

- 29d7772: Defer prewarm jobs when the transform service signals temporary overload. Bound the deferrals and keep upstream response bodies out of job errors.
- f3c1af5: Allow up to eight capacity deferrals before ordinary failure retries begin.

## 0.4.0

- Fail readiness when eligible prewarm jobs wait for two minutes without worker activity.

## 0.3.3

### Patch Changes

- Restore installable public packages by resolving workspace dependencies before publication.

## 0.3.2
