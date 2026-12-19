---
"@keenpix/app": patch
"@keenpix/worker": patch
"@keenpix/docs": patch
---

Allow the app and worker to share a tagged prewarm queue on Dragonfly with hashtag locking enabled. Existing queues keep their current keys when KEENPIX_QUEUE_PREFIX is unset.
