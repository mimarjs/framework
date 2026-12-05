// Vite's development server as `mimar dev` runs it, in a process of its own: the application's own Vite and its
// vite.config, started from the application's root as `npx vite` would start them. It stops when `mimar dev` closes the
// IPC channel to it (on every platform: Windows has no SIGTERM), or when `mimar dev` goes away and the channel closes.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type * as Vite from 'vite'

const stopped = new AbortController()
process.once('disconnect', () => stopped.abort())
process.once('SIGINT', () => stopped.abort())
process.once('SIGTERM', () => stopped.abort())
process.channel?.unref()

try {
    const root = process.cwd()
    const entry = createRequire(join(root, 'package.json')).resolve('vite')
    const { createServer } = (await import(pathToFileURL(entry).href)) as typeof Vite
    const server = await createServer({ root })
    await server.listen()
    server.printUrls()
    const stop = () => {
        void server.close().finally(() => process.exit())
    }
    if (stopped.signal.aborted || !process.connected) stop()
    else stopped.signal.addEventListener('abort', stop, { once: true })
} catch (error) {
    process.stderr.write(
        `Vite's development server could not start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    )
    process.exit(1)
}
