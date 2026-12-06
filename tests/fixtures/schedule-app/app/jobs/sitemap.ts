import { defineJob } from 'mimar/queue'
import { seen } from '../../seen.ts'

export const BuildSitemap = defineJob({
    name: 'sitemap.build',
    handle(payload: { full: boolean }) {
        seen.push(`sitemap full=${payload.full}`)
    },
})
