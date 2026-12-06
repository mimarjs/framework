import { defineJob } from 'mimarjs/queue'

export const BuildSitemap = defineJob({
    name: 'sitemap.build',
    async handle(payload: { full: boolean }) {
        void payload.full
    },
})
