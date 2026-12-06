// Each run is added to storage/jobs.log with the worker's process id, for the tests to see the worker run it.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { defineJob } from 'mimarjs/queue'

export const Note = defineJob({
    name: 'note',
    handle(payload: { text: string }) {
        const storage = join(import.meta.dirname, '..', '..', 'storage')
        mkdirSync(storage, { recursive: true })
        appendFileSync(join(storage, 'jobs.log'), `${process.pid} ${payload.text}\n`)
    },
})
