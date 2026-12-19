---
"@keenpix/transform-app": patch
---

Allow short bursts of image requests to wait for a free transform slot. Return a retryable busy response to prewarm workers when capacity is full.
