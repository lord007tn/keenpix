import { describe, expect, it } from 'vitest'
import { getInspectorAxis } from './get-inspector-axis'

describe('getInspectorAxis', () => {
  it('centers an image that is smaller than the pane', () => {
    expect(getInspectorAxis(400, 100, 0.9)).toEqual({
      center: 0.5,
      offset: 150,
      pan: 0.5,
      start: 0,
      ticks: 100,
      visible: 1,
    })
  })

  it.each([
    [-3, 0.1, 0, 0],
    [0.5, 0.5, -800, 0.5],
    [4, 0.9, -1600, 1],
  ])('keeps center %s inside the image edges', (center, held, offset, pan) => {
    const axis = getInspectorAxis(400, 2000, center)
    expect(axis.center).toBeCloseTo(held)
    expect(axis.offset).toBe(offset)
    expect(axis.pan).toBeCloseTo(pan)
    expect(axis.visible).toBeCloseTo(0.2)
  })

  it('holds the same image point in the middle when the zoom changes', () => {
    for (const size of [1000, 2000, 8000]) {
      const { offset } = getInspectorAxis(400, size, 0.3)
      expect((200 - offset) / size).toBeCloseTo(0.3)
    }
  })
})
