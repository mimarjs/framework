import { text } from 'mimarjs/http'
import type { Router } from 'mimarjs/routing'
import * as greeting from '../app/http/handlers/greeting.ts'
import { Note } from '../app/jobs/note.ts'

export default function web(route: Router): void {
    route.get('/greeting', greeting.show)
    route.get('/pid', () => text(String(process.pid)))
    route.get('/note', async () => {
        await Note.dispatch({ text: 'queued' })
        return text('Queued.')
    })
    route.get('/crash', () => {
        setImmediate(() => process.exit(3))
        return text('Crashing.')
    })
}
