// The tags that load a page's scripts and styles from Vite: from its development server while it runs (it writes its
// URL to public/hot), otherwise from the build manifest (public/build/manifest.json). Laravel's @vite directive.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MimarError } from '../errors/index.ts'
import { requestSlot } from '../http/index.ts'
import { currentApplication } from '../scope/index.ts'
import { type Html, html } from '../view/index.ts'

/** One entry of Vite's build manifest. */
interface Chunk {
    readonly file: string
    readonly css?: readonly string[]
    readonly imports?: readonly string[]
    /** A Subresource Integrity hash, which plugins such as vite-plugin-manifest-sri add. */
    readonly integrity?: string
}

interface LoadedManifest {
    readonly path: string
    /** The file as read, to tell a rebuilt manifest from the one already parsed. */
    readonly raw: string
    readonly chunks: Readonly<Record<string, Chunk>>
    /** Integrity hashes by built file: a chunk names its stylesheets by file, not by manifest key. */
    readonly integrity: ReadonlyMap<string, string>
    readonly hash: string
}

export interface ViteOptions {
    /** The application's public directory, as an absolute path. */
    readonly publicPath: string
    /** Where the development server writes its URL, as an absolute path. */
    readonly hotFile: string
    /** The build output inside the public directory, as Vite's `build.outDir` names it. */
    readonly buildDirectory: string
    /** A prefix for built assets' URLs, such as a CDN. */
    readonly assetUrl: string | null
    /**
     * Whether every render checks for the hot file and a newer manifest. On in debug mode, so starting the development
     * server or building again takes effect at once; off otherwise, where both are read once.
     */
    readonly watch: boolean
}

/** The build manifest cannot be read. */
export class ViteManifestNotFoundError extends MimarError {
    readonly path: string

    constructor(path: string) {
        super(
            'E_VITE_MANIFEST_NOT_FOUND',
            `The Vite manifest ${path} does not exist. Run npm run build, or npm run dev for the development server.`,
        )
        this.path = path
    }
}

/** An entry point or asset that the build manifest does not list. */
export class ViteEntryNotFoundError extends MimarError {
    readonly entry: string

    constructor(entry: string) {
        super(
            'E_VITE_ENTRY_NOT_FOUND',
            `${entry} is not in the Vite manifest. Add it to \`input\` in vite.config.ts and run npm run build.`,
        )
        this.entry = entry
    }
}

const cssPath = /\.(css|less|sass|scss|styl|stylus|pcss|postcss)(\?[^.]*)?$/

/** Reads the hot file and the manifest, and renders tags from them. One per application. */
export class Vite {
    readonly #options: ViteOptions
    #hot: { readonly url: string | null } | null = null
    #manifest: LoadedManifest | null = null
    readonly #nonces = new WeakMap<object, string>()

    constructor(options: ViteOptions) {
        this.#options = options
    }

    /** The development server's URL while it runs, or `null`. */
    hotUrl(): string | null {
        if (!this.#options.watch && this.#hot !== null) return this.#hot.url
        let url: string | null = null
        try {
            url = readFileSync(this.#options.hotFile, 'utf8').trim().replace(/\/+$/, '')
        } catch {}
        this.#hot = { url: url === '' ? null : url }
        return this.#hot.url
    }

    /** The tags that load `entries`, with their stylesheets and the modules they import. */
    tags(entries: readonly string[], nonce: string | null): Html {
        const hot = this.hotUrl()
        if (hot !== null) {
            return lines([
                script(`${hot}/@vite/client`, undefined, nonce),
                ...entries.map((entry) =>
                    cssPath.test(entry) ? stylesheet(`${hot}/${entry}`, undefined, nonce) : script(`${hot}/${entry}`, undefined, nonce),
                ),
            ])
        }
        const manifest = this.#load()
        const stylesheets: string[] = []
        const preloads: string[] = []
        const scripts: string[] = []
        for (const entry of entries) {
            const chunk = manifest.chunks[entry]
            if (chunk === undefined) throw new ViteEntryNotFoundError(entry)
            collect(manifest.chunks, entry, new Set(), stylesheets, preloads)
            addOnce(cssPath.test(chunk.file) ? stylesheets : scripts, chunk.file)
        }
        const integrity = (file: string) => manifest.integrity.get(file)
        return lines([
            ...stylesheets.map((file) => stylesheet(this.#url(file), integrity(file), nonce)),
            ...preloads
                .filter((file) => !scripts.includes(file))
                .map((file) => html`<link ${{ rel: 'modulepreload', href: this.#url(file), integrity: integrity(file), nonce }}>`),
            ...scripts.map((file) => script(this.#url(file), integrity(file), nonce)),
        ])
    }

    /** The URL of a file Vite processed, such as an image an entry imports. */
    asset(path: string): string {
        const key = path.replace(/^\/+/, '')
        const hot = this.hotUrl()
        if (hot !== null) return `${hot}/${key}`
        const chunk = this.#load().chunks[key]
        if (chunk === undefined) throw new ViteEntryNotFoundError(key)
        return this.#url(chunk.file)
    }

    /** React Fast Refresh's preamble while the development server runs; nothing otherwise. Goes before the tags. */
    reactRefresh(nonce: string | null): Html {
        const hot = this.hotUrl()
        if (hot === null) return html``
        return html`<script ${{ type: 'module', nonce }}>
import RefreshRuntime from ${`${hot}/@react-refresh`}
RefreshRuntime.injectIntoGlobalHook(window)
window.$RefreshReg$ = () => {}
window.$RefreshSig$ = () => (type) => type
window.__vite_plugin_react_preamble_installed__ = true
</script>`
    }

    /** A hash of the build manifest, which changes with every build; `null` while the development server runs. */
    manifestHash(): string | null {
        if (this.hotUrl() !== null) return null
        try {
            return this.#load().hash
        } catch (error) {
            if (error instanceof ViteManifestNotFoundError) return null
            throw error
        }
    }

    /** The request's nonce for the Content-Security-Policy header, made on first use, or `nonce` when given. */
    useCspNonce(request: object, nonce?: string): string {
        const value = nonce ?? this.#nonces.get(request) ?? randomBytes(16).toString('base64url')
        this.#nonces.set(request, value)
        return value
    }

    cspNonce(request: object | undefined): string | null {
        return request === undefined ? null : (this.#nonces.get(request) ?? null)
    }

    #url(file: string): string {
        const build = this.#options.buildDirectory.replace(/^\/+|\/+$/g, '')
        // An empty build directory must not make //file, which a browser reads as another host.
        const path = build === '' ? `/${file}` : `/${build}/${file}`
        const base = this.#options.assetUrl?.replace(/\/+$/, '') ?? ''
        return `${base}${path}`
    }

    /** Vite's own place for the manifest, unless only laravel-vite-plugin's place has one. */
    #manifestPath(): string {
        const build = join(this.#options.publicPath, this.#options.buildDirectory)
        const vite = join(build, '.vite', 'manifest.json')
        const plugin = join(build, 'manifest.json')
        return !existsSync(vite) && existsSync(plugin) ? plugin : vite
    }

    #load(): LoadedManifest {
        if (!this.#options.watch && this.#manifest !== null) return this.#manifest
        const path = this.#manifestPath()
        let raw: string
        try {
            raw = readFileSync(path, 'utf8')
        } catch {
            throw new ViteManifestNotFoundError(path)
        }
        // Compared by contents: a modification time can repeat within one tick of a coarse clock (Windows), which
        // would keep serving the entries of the build before.
        if (this.#manifest !== null && this.#manifest.path === path && this.#manifest.raw === raw) return this.#manifest
        let chunks: Record<string, Chunk>
        try {
            chunks = JSON.parse(raw) as Record<string, Chunk>
        } catch {
            throw new MimarError('E_VITE_MANIFEST_INVALID', `${path} is not a Vite manifest: it is not JSON. Run npm run build again.`)
        }
        const integrity = new Map<string, string>()
        for (const chunk of Object.values(chunks)) if (chunk.integrity) integrity.set(chunk.file, chunk.integrity)
        const hash = createHash('sha256').update(raw).digest('hex').slice(0, 32)
        this.#manifest = { path, raw, chunks, integrity, hash }
        return this.#manifest
    }
}

/**
 * Gathers the stylesheets and modules that `key` imports, depth first, so an imported module's styles come before the
 * importer's own and its own win the cascade.
 */
function collect(
    chunks: Readonly<Record<string, Chunk>>,
    key: string,
    visited: Set<string>,
    stylesheets: string[],
    preloads: string[],
): void {
    if (visited.has(key)) return
    visited.add(key)
    const chunk = chunks[key]
    if (chunk === undefined) return
    for (const imported of chunk.imports ?? []) {
        const dependency = chunks[imported]
        if (dependency !== undefined) addOnce(preloads, dependency.file)
        collect(chunks, imported, visited, stylesheets, preloads)
    }
    for (const css of chunk.css ?? []) addOnce(stylesheets, css)
}

function addOnce(list: string[], item: string): void {
    if (!list.includes(item)) list.push(item)
}

function script(src: string, integrity: string | undefined, nonce: string | null): Html {
    return html`<script ${{ type: 'module', src, integrity, nonce }}></script>`
}

function stylesheet(href: string, integrity: string | undefined, nonce: string | null): Html {
    return html`<link ${{ rel: 'stylesheet', href, integrity, nonce }}>`
}

function lines(tags: readonly Html[]): Html {
    return html`${tags.map((tag, index) => (index === 0 ? tag : html`\n${tag}`))}`
}

function manager(helper: string): Vite {
    return currentApplication(helper).resolve(Vite)
}

/**
 * The tags that load entry points and everything they need: `vite('resources/css/app.css', 'resources/js/app.tsx')`.
 * They point at the development server while it runs, and at the build otherwise.
 */
export const vite: {
    (...entries: string[]): Html
    /** The URL of a file Vite processed: `vite.asset('resources/images/logo.svg')`. */
    asset(path: string): string
    /**
     * A nonce for this request, added to every tag `vite()` renders: put it in the Content-Security-Policy header. Made
     * on first use; pass one to use your own.
     */
    useCspNonce(nonce?: string): string
    /** This request's nonce, for inline scripts of your own, or `null` when none was made. */
    cspNonce(): string | null
    /** Whether the development server is running. */
    isRunningHot(): boolean
    /** A hash of the build manifest, which changes with every build: an asset version. `null` while running hot. */
    manifestHash(): string | null
} = Object.assign(
    (...entries: string[]): Html => {
        const vite = manager('vite()')
        return vite.tags(entries, vite.cspNonce(requestSlot.get()))
    },
    {
        asset: (path: string): string => manager('vite.asset()').asset(path),
        useCspNonce(nonce?: string): string {
            const request = requestSlot.get()
            if (request === undefined)
                throw new MimarError(
                    'E_VITE_OUTSIDE_REQUEST',
                    "vite.useCspNonce() makes a nonce for one request's page, so it works only while handling a request.",
                )
            return manager('vite.useCspNonce()').useCspNonce(request, nonce)
        },
        cspNonce: (): string | null => manager('vite.cspNonce()').cspNonce(requestSlot.get()),
        isRunningHot: (): boolean => manager('vite.isRunningHot()').hotUrl() !== null,
        manifestHash: (): string | null => manager('vite.manifestHash()').manifestHash(),
    },
)

/** React Fast Refresh's preamble, before `vite()`'s tags, in a layout whose HTML Vite does not serve. */
export function viteReactRefresh(): Html {
    const vite = manager('viteReactRefresh()')
    return vite.reactRefresh(vite.cspNonce(requestSlot.get()))
}
