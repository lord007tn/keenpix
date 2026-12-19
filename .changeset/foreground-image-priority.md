---
'@keenpix/transform-app': patch
'@keenpix/worker': patch
---

Reserve at least half the transform slots for live image requests. Prewarming and stale refreshes share the remaining capacity. Workers can defer a busy prewarm job up to eight times before using ordinary failure retries.
