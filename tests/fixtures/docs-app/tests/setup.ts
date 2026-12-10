import { Application } from 'mimarjs'
import { defineTests } from 'mimarjs/testing'

const app = Application.configure({ basePath: `${import.meta.dirname}/..` }).create()

export const test = defineTests(app, {
    env: { LOG_CHANNEL: 'null' },
})
