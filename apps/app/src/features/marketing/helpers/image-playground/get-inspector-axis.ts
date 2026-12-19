/**
 * Places one axis of a zoomed image in an inspection pane. `center` is the
 * image position (0–1) to hold in the middle; it is clamped so the pane never
 * shows past an edge, and an image smaller than the pane is centered.
 * `start` and `visible` are the shown range as fractions of the image.
 */
export function getInspectorAxis(
  paneSize: number,
  imageSize: number,
  center: number,
) {
  if (imageSize <= paneSize) {
    return {
      center: 0.5,
      offset: Math.round((paneSize - imageSize) / 2),
      pan: 0.5,
      start: 0,
      ticks: 100,
      visible: 1,
    }
  }
  const visible = paneSize / imageSize
  const clamped = Math.min(1 - visible / 2, Math.max(visible / 2, center))
  const start = clamped - visible / 2
  return {
    center: clamped,
    offset: 0 - Math.round(start * imageSize),
    pan: start / (1 - visible),
    start,
    // Home and End land exactly on an edge. One arrow moves at most a quarter pane.
    ticks:
      paneSize > 0
        ? Math.max(100, Math.ceil((4 * (imageSize - paneSize)) / paneSize))
        : 100,
    visible,
  }
}
