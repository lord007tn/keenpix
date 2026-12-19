import { createFileRoute } from '@tanstack/react-router'
import { ImageAudit } from '@/features/audit/image-audit'
import { absoluteUrl, seo } from '@/shared/seo'

export const Route = createFileRoute('/image-audit')({
  head: () => {
    const url = absoluteUrl('/image-audit')
    return {
      links: [{ rel: 'canonical', href: url }],
      meta: seo({
        title: 'Free Website Image Audit | Keenpix',
        description:
          'Find oversized images on mobile and desktop. Check a public page or open a Lighthouse report locally to prioritize image fixes by estimated byte savings.',
        url,
      }),
    }
  },
  component: ImageAudit,
})
