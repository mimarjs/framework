// Each time the server starts, its process id is added to storage/servers.log, for the tests to count restarts.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from './bootstrap.ts'

if (process.argv[2] === 'serve') {
    mkdirSync(join(import.meta.dirname, 'storage'), { recursive: true })
    appendFileSync(join(import.meta.dirname, 'storage', 'servers.log'), `${process.pid}\n`)
}

await app.run()
