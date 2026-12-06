// Registering route files: what `.withRouting((routing) => …)` and a provider's `app.routing()` receive.
import type { ChannelFile } from '../broadcast/index.ts'
import type { HealthCheck } from '../http/index.ts'
import { normalizePath } from './paths.ts'
import { type RouteDefinition, type Router, RouterRecorder } from './router.ts'

/** A route file: `export default (route: Router) => { … }`. */
export type RouteFile = (route: Router) => void

interface FileEntry {
    readonly group: 'web' | 'api' | null
    readonly prefix: string
    readonly file: RouteFile
}

export class Routing {
    readonly #files: FileEntry[] = []
    readonly #channels: ChannelFile[] = []
    readonly #assets: string[] = []
    #health: { path: string; checks: HealthCheck[] } | null = null

    /** Browser routes: the `web` middleware group (sessions, CSRF, Inertia). */
    web(file: RouteFile): this {
        this.#files.push({ group: 'web', prefix: '', file })
        return this
    }

    /** Stateless routes under `/api` (or `prefix`): the `api` middleware group; errors are always JSON. */
    api(file: RouteFile, options: { prefix?: string } = {}): this {
        this.#files.push({ group: 'api', prefix: options.prefix ?? '/api', file })
        return this
    }

    /**
     * Who may subscribe to private and presence channels: `routes/channels.ts`. With one, the application answers
     * `POST /broadcasting/auth` in the `web` group.
     */
    channels(file: ChannelFile): this {
        this.#channels.push(file)
        return this
    }

    /** Routes with no middleware group and no prefix: webhooks. */
    routes(file: RouteFile): this {
        this.#files.push({ group: null, prefix: '', file })
        return this
    }

    /** The health route, answered before any middleware. Checks are added together (by the application and packages). */
    health(path: string, checks: readonly HealthCheck[] = []): this {
        const normalized = normalizePath(path)
        this.#health = { path: normalized, checks: [...(this.#health?.checks ?? []), ...checks] }
        return this
    }

    /** A package's prebuilt frontend files, served under /vendor/<provider name>/. */
    assets(directory: string): this {
        this.#assets.push(directory)
        return this
    }

    get healthRoute(): { path: string; checks: readonly HealthCheck[] } | null {
        return this.#health
    }

    get channelFiles(): readonly ChannelFile[] {
        return this.#channels
    }

    /** Runs every route file and returns the definitions, in registration order. */
    collect(): { definitions: RouteDefinition[]; fallback: RouteDefinition | null } {
        const definitions: RouteDefinition[] = []
        let fallback: RouteDefinition | null = null
        for (const entry of this.#files) {
            const recorder = new RouterRecorder(entry.group, entry.prefix, definitions)
            entry.file(recorder)
            fallback = recorder.fallbackDefinition ?? fallback
        }
        return { definitions, fallback }
    }
}
