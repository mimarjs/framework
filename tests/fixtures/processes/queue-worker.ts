// One process of the queue worker tests, on a SQLite database in the directory it is given. `setup` makes the tables
// and dispatches a job; `work` runs `queue:work` until it stops or is killed. The jobs write marker files, so the test
// can see what they did.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateKey } from 'mimarjs/crypt'
import { defineJob, queue } from 'mimarjs/queue'
import { app as fixture } from '../app/bootstrap.ts'

const [directory, mode, job, ...rest] = process.argv.slice(2)
const mark = (name: string) => writeFileSync(join(directory!, name), String(process.pid))

// Started, then left running until the test kills its worker; done on its next attempt.
const Interrupted = defineJob({
    name: 'interrupted',
    tries: 2,
    timeout: '1s',
    async handle(_payload: null, attempt) {
        mark(`started-${attempt.attempt}`)
        if (attempt.attempt === 1) await new Promise<void>(() => {})
        mark('done')
    },
})

// Blocks the event loop past its timeout and the grace, so only the watchdog can stop it.
const Blocking = defineJob({
    name: 'blocking',
    timeout: '200ms',
    handle() {
        mark('started-1')
        const until = performance.now() + 20_000
        while (performance.now() < until) {
            // A tight CPU loop.
        }
        mark('done')
    },
})

// Never ends and ignores its signal: hung after its timeout and the grace.
const Hanging = defineJob({
    name: 'hanging',
    timeout: '200ms',
    handle() {
        mark('started-1')
        return new Promise<void>(() => {})
    },
})

const jobs = { interrupted: Interrupted, blocking: Blocking, hanging: Hanging }

const app = fixture.fresh({
    env: {
        APP_ENV: 'local',
        APP_KEY: generateKey(),
        LOG_CHANNEL: 'stderr',
        CACHE_STORE: 'memory',
        DB_CONNECTION: 'sqlite',
        DB_DATABASE: join(directory!, 'queue.sqlite'),
        QUEUE_CONNECTION: 'database',
        QUEUE_RETRY_AFTER: '3s',
        QUEUE_TIMEOUT_GRACE: '200ms',
    },
    register: (registrar) => registrar.add(...Object.values(jobs)),
})

if (mode === 'setup') {
    await app.boot()
    await app.scope(async () => {
        await queue.createTables()
        await jobs[job as keyof typeof jobs].dispatch()
    })
    await app.close()
} else {
    await app.run(['queue:work', '--sleep=0.05', ...rest])
}
