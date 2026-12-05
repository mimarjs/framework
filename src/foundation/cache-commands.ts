// The cache commands: cache:clear, cache:forget and cache:prune, on the default store (CACHE_STORE) or a named one.
import { CacheManager } from '../cache/index.ts'
import { arg, defineCommand } from '../console/index.ts'
import { currentApplication } from '../scope/index.ts'

function manager(command: string): CacheManager {
    return currentApplication(command).resolve(CacheManager)
}

const storeArgument = arg.string('The store: database, file, memory, null, redis or a registered one. Default: CACHE_STORE.').optional()

const clear = defineCommand({
    name: 'cache:clear',
    description: "Remove every entry of a cache store under this application's prefix. Locks stay.",
    args: { store: storeArgument },
    async run({ args, io }) {
        const caches = manager('cache:clear')
        const name = args.store ?? caches.config.store
        await caches.store(name).flush()
        io.success(`The ${name} cache store is clear.`)
    },
})

const forget = defineCommand({
    name: 'cache:forget',
    description: 'Remove one key from a cache store.',
    args: { key: arg.string('The key, as the application uses it: rates, users:42.'), store: storeArgument },
    async run({ args, io }) {
        const caches = manager('cache:forget')
        const name = args.store ?? caches.config.store
        if (await caches.store(name).forget(args.key)) io.success(`Removed "${args.key}" from the ${name} cache store.`)
        else io.line(`The ${name} cache store holds no "${args.key}".`)
    },
})

const prune = defineCommand({
    name: 'cache:prune',
    description: 'Remove the expired entries and locks of a cache store. Redis removes its own; the others keep them until read or pruned.',
    args: { store: storeArgument },
    async run({ args, io }) {
        const caches = manager('cache:prune')
        const name = args.store ?? caches.config.store
        const removed = await caches.prune(name)
        if (removed === null) io.line(`The ${name} cache store removes expired entries itself.`)
        else io.success(`Removed ${removed} expired ${removed === 1 ? 'entry' : 'entries'} from the ${name} cache store.`)
    },
})

export const cacheCommands = Object.freeze([clear, forget, prune])
