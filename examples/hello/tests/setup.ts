import { defineTests } from 'mimar/testing'
import { app } from 'app/bootstrap/app'

/** The test application is the real one, with these differences. */
export const test = defineTests(app, {
    env: {
        LOG_CHANNEL: 'null',
        GREETING_API_KEY: 'test-key',
        GREETING_CAPACITY: '3',
    },
})
