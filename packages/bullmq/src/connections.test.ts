import { describe, expect, it } from 'vitest'
import {
  createQueueProducerConnection,
  createQueueWorkerConnection,
} from './connections'
import { getPrewarmQueuePrefix } from './jobs/prewarm'

describe('prewarm queue keys', () => {
  it('keeps existing jobs reachable when the prefix is omitted or empty', () => {
    expect(getPrewarmQueuePrefix()).toBe('bull')
    expect(getPrewarmQueuePrefix('')).toBe('bull')
  })

  it('preserves the complete hash tag', () => {
    expect(getPrewarmQueuePrefix('{shop_1-dev}')).toBe('{shop_1-dev}')
  })

  it.each([
    'tenant',
    '{}',
    '{a}{b}',
    ' {a}',
    '{a:b}',
    `{${'x'.repeat(81)}}`,
  ])('rejects invalid tags instead of falling back to the shared default (%s)', (tag) => {
    expect(() => getPrewarmQueuePrefix(tag)).toThrow('KEENPIX_QUEUE_PREFIX')
  })
})

describe('BullMQ connections', () => {
  it('gives producers a fail-fast contract and workers a persistent contract', () => {
    const producer = createQueueProducerConnection('redis://127.0.0.1:6379')
    const worker = createQueueWorkerConnection('redis://127.0.0.1:6379')
    expect(producer.options.lazyConnect).toBe(true)
    expect(producer.options.maxRetriesPerRequest).toBe(1)
    expect(worker.options.lazyConnect).toBe(true)
    expect(worker.options.maxRetriesPerRequest).toBeNull()

    producer.disconnect()
    worker.disconnect()
  })
})
