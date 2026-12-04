import { defineTests } from 'mimar/testing'
import { app } from 'app/bootstrap/app'

/** The test application is the real one, with these differences. */
export const test = defineTests(app, {
    env: {
        LOG_CHANNEL: 'null',
        SESSION_DRIVER: 'memory',
    },
})
