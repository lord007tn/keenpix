---
"@keenpix/transform-app": patch
"@keenpix/docs": patch
---

Let waiting image requests start during small cache writes while keeping eight concurrent renders and bounding extra output buffers to 4 MiB. Busy image responses explicitly disable caching.
