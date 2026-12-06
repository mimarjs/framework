import { defineJob } from 'mimar/queue'

export const BuildSitemap = defineJob({
    name: 'sitemap.build',
    async handle(payload: { full: boolean }) {
        void payload.full
    },
})
