import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { OwnImagePlayground } from './own-image-playground'

it('server-renders a local-only picker with no invented result', () => {
  const html = renderToStaticMarkup(createElement(OwnImagePlayground))
  expect(html).toContain('id="try-your-image"')
  expect(html).toContain('type="file"')
  expect(html).toContain('accept="image/jpeg,image/png,image/webp"')
  expect(html).toContain('No upload, no account, nothing')
  expect(html).toContain('href="#demo"')
  expect(html).toContain('href="/image-audit"')
  expect(html).toContain('href="/signup"')
  expect(html).not.toContain('fewer bytes')
  expect(html).not.toContain('Download')
})
