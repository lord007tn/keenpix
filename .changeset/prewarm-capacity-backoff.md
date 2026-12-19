---
"@keenpix/worker": patch
---

Defer prewarm jobs when the transform service signals temporary overload. Bound the deferrals and keep upstream response bodies out of job errors.
