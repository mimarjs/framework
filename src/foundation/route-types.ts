// `mimar types`: writes `.mimar/routes.ts`, the links browser code imports as `app/generated/routes`. Server code links
// by handler (`route(posts.show, { post })`); browser code cannot import handlers at run time, so it gets one
// `clientRoute()` per route, typed from its handler through `import type`, which leaves no server code in the bundle.
// Everything comes from the booted application: its routes, and the exports of its handlers folder.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MimarError } from '../errors/index.ts'
import { camel } from '../str/index.ts'
import type { Application } from './application.ts'
import { discoverModules } from './discovery.ts'

/** Where the file goes, from the application root. */
export const routeTypesPath = '.mimar/routes.ts'

/** A route that is not in the file, because its handler is not a named export of a file in the handlers folder. */
export interface SkippedRoute {
    readonly method: string
    readonly path: string
    /** The handler's function name, or `(anonymous)`. */
    readonly handler: string
}

/** The file `mimar types` writes, and the routes it leaves out. */
export interface RouteTypes {
    readonly source: string
    readonly skipped: readonly SkippedRoute[]
}

interface Export {
    /** `app/http/handlers/auth/register.ts`. */
    readonly file: string
    /** The file's path in the handlers folder, without `.ts`, camelCased: `['auth', 'register']`. */
    readonly keys: readonly string[]
    readonly name: string
}

interface Entry {
    readonly from: Export
    readonly method: string
    readonly path: string
    readonly also: string[]
}

type Tree = Map<string, Tree | Entry>

/** Words that cannot name an import. */
const reserved =
    /^(?:break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|import|in|instanceof|new|null|return|super|switch|this|throw|true|try|typeof|var|void|while|with|yield|let|static|implements|interface|package|private|protected|public|await)$/

const identifier = /^[A-Za-z_$][\w$]*$/

function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0
}

function quote(text: string): string {
    return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

/** The method a link uses: the route's first one that is not HEAD, lowercased as Inertia writes it. */
function methodOf(methods: readonly string[]): string {
    return (methods.find((method) => method !== 'HEAD') ?? methods[0] ?? 'GET').toLowerCase()
}

/** Every function a file in the handlers folder exports by name, with where it is. The first export of a function wins. */
async function handlerExports(app: Application): Promise<Map<unknown, Export>> {
    const found = new Map<unknown, Export>()
    const folder = app.handlersFolder
    if (folder === false) return found
    const prefix = `${folder.replace(/\\/g, '/').replace(/^\.\/|\/+$/g, '')}/`
    for (const { file, exports } of await discoverModules(app.basePath, folder)) {
        const keys = file
            .slice(prefix.length)
            .replace(/\.ts$/, '')
            .split('/')
            .map((segment) => camel(segment) || segment)
        for (const name of Object.keys(exports).sort(compare)) {
            const value = exports[name]
            if (name === 'default' || typeof value !== 'function' || found.has(value)) continue
            found.set(value, { file, keys, name })
        }
    }
    return found
}

function place(tree: Tree, entry: Entry): void {
    const path = [...entry.from.keys, entry.from.name]
    let node = tree
    path.forEach((key, index) => {
        const last = index === path.length - 1
        const existing = node.get(key)
        const name = `routes.${path.slice(0, index + 1).join('.')}`
        if (existing === undefined) {
            const next: Tree | Entry = last ? entry : new Map()
            node.set(key, next)
            if (!last) node = next as Tree
            return
        }
        if (last || !(existing instanceof Map)) {
            const other =
                existing instanceof Map ? 'a folder of handlers' : `${(existing as Entry).from.name} in ${(existing as Entry).from.file}`
            throw new MimarError(
                'E_ROUTE_TYPES_CONFLICT',
                `mimar types: ${name} would be both ${last ? `${entry.from.name} in ${entry.from.file}` : `the handlers in ${entry.from.file}`} and ${other}. Rename the export or the file.`,
            )
        }
        node = existing
    })
}

/** The aliases of the handler files: their keys joined by `_`, unique, and never a reserved word. */
function aliases(entries: readonly Entry[]): Map<string, string> {
    const byFile = new Map<string, string>()
    const taken = new Set<string>()
    const files = [...new Map(entries.map((entry) => [entry.from.file, entry.from.keys])).entries()].sort(([a], [b]) => compare(a, b))
    for (const [file, keys] of files) {
        const base = keys.map((key) => key.replace(/[^\w$]/g, '_')).join('_')
        let alias = reserved.test(base) || !identifier.test(base) ? `${base.replace(/^(?=\d)/, '_')}_` : base
        for (let count = 2; taken.has(alias); count++) alias = `${base}_${count}`
        taken.add(alias)
        byFile.set(file, alias)
    }
    return byFile
}

function render(tree: Tree, alias: Map<string, string>, depth: number): string[] {
    const indent = '    '.repeat(depth)
    const lines: string[] = []
    for (const key of [...tree.keys()].sort(compare)) {
        const node = tree.get(key)!
        const name = identifier.test(key) ? key : quote(key)
        if (node instanceof Map) {
            lines.push(`${indent}${name}: {`, ...render(node, alias, depth + 1), `${indent}},`)
            continue
        }
        const from = alias.get(node.from.file)!
        const type = identifier.test(node.from.name) ? `typeof ${from}.${node.from.name}` : `(typeof ${from})[${quote(node.from.name)}]`
        if (node.also.length > 0) lines.push(`${indent}// Also on ${node.also.join(', ')}: links use the first route.`)
        lines.push(`${indent}${name}: clientRoute<${type}, ${quote(node.method)}>(${quote(node.method)}, ${quote(node.path)}),`)
    }
    return lines
}

/** The text of `.mimar/routes.ts` for the booted application: the same for the same routes, on every system. */
export async function routeTypes(app: Application): Promise<RouteTypes> {
    const handlers = await handlerExports(app)
    const entries = new Map<unknown, Entry>()
    const skipped: SkippedRoute[] = []
    for (const route of app.routes.linkable()) {
        const method = methodOf(route.methods)
        const known = entries.get(route.handler)
        if (known !== undefined) {
            known.also.push(`${method.toUpperCase()} ${route.path}`)
            continue
        }
        const from = handlers.get(route.handler)
        if (from === undefined) {
            skipped.push({ method: method.toUpperCase(), path: route.path, handler: route.handler.name || '(anonymous)' })
            continue
        }
        entries.set(route.handler, { from, method, path: route.path, also: [] })
    }
    const tree: Tree = new Map()
    for (const entry of entries.values()) place(tree, entry)
    const alias = aliases([...entries.values()])
    const header = [
        "// Generated by `mimar types` from the application's routes. Do not edit: it is written again when they change.",
        '// Browser code imports it as app/generated/routes.',
    ]
    if (entries.size === 0) return { source: [...header, 'export const routes = {} as const', ''].join('\n'), skipped }
    const imports = [...alias.entries()]
        .sort(([a], [b]) => compare(a, b))
        .map(([file, name]) => `import type * as ${name} from ${quote(`../${file}`)}`)
    const source = [
        ...header,
        "import { clientRoute } from 'mimarjs/client'",
        ...imports,
        '',
        'export const routes = {',
        ...render(tree, alias, 1),
        '} as const',
        '',
    ].join('\n')
    return { source, skipped }
}

/** Whether `.mimar/routes.ts` holds `source` already. */
export function routeTypesCurrent(app: Application, source: string): boolean {
    const path = join(app.basePath, routeTypesPath)
    return existsSync(path) && readFileSync(path, 'utf8') === source
}

/** Writes `.mimar/routes.ts` when its text changes, so a watcher of the file sees no change otherwise. True when written. */
export function writeRouteTypes(app: Application, source: string): boolean {
    if (routeTypesCurrent(app, source)) return false
    mkdirSync(join(app.basePath, '.mimar'), { recursive: true })
    writeFileSync(join(app.basePath, routeTypesPath), source)
    return true
}
