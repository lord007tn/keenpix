import type { PrewarmTransformContract } from '@keenpix/contracts/transform'

export const PREWARM_QUEUE_NAME = 'keenpix-prewarm-v1'
export const PREWARM_JOB_NAME = 'transform.v1'
const QUEUE_TAG = /^\{[A-Za-z0-9_-]{1,80}\}$/

export function getPrewarmQueuePrefix(prefix?: string) {
  // The existing queue lives under bull:keenpix-prewarm-v1. A new prefix
  // selects a separate queue, so never infer it from a shared Redis URL.
  if (!prefix) {
    return 'bull'
  }
  if (!QUEUE_TAG.test(prefix)) {
    throw new Error('KEENPIX_QUEUE_PREFIX must be a hash tag such as {keenpix}')
  }
  return prefix
}
export type PrewarmTransformJob = PrewarmTransformContract
