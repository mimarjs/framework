// Package assets: the built files a provider serves under /vendor/<provider>/, and links to them with a content hash
// (`/vendor/billing/portal.js?id=3f2a…`), so a browser may keep a file until the package changes it.
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { MimarError } from '../errors/index.ts'
import { file, type HttpRequest, type HttpResponse } from '../http/index.ts'
import { scope } from '../scope/index.ts'
import { isHiddenPath } from '../support/index.ts'

export interface VendorAssetsOptions {
    /** The folders each provider serves, by its name, searched in order. */
    readonly folders: ReadonlyMap<string, readonly string[]>
    /** The application's public folder: its `vendor/<name>/<file>` is served in place of the package's file. */
    readonly publicDirectory: string | null
    /** ASSET_URL: links point there instead of at the application. */
    readonly assetUrl: string | null
    /** Hash a file again for every link, so that a rebuilt file gets a new link (APP_DEBUG). */
    readonly watch: boolean
}

/** A link with the current hash is cached for a year: the hash changes with the file. */
const immutable = 'public, max-age=31536000, immutable'
/** As the public folder's files are cached. */
const revalidated = 'public, max-age=3600'

/** The file at `relative` inside `root`, or null when there is none or the path would leave the folder. */
function inside(root: string, relative: string): string | null {
    if (relative === '' || relative.includes('\0') || isHiddenPath(relative)) return null
    const candidate = normalize(join(root, relative))
    if (!candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return null
    try {
        return statSync(candidate).isFile() ? candidate : null
    } catch {
        return null
    }
}

/** The files packages serve, for one application. */
export class VendorAssets {
    readonly #options: VendorAssetsOptions
    readonly #hashes = new Map<string, string>()

    constructor(options: VendorAssetsOptions) {
        this.#options = options
    }

    /** The names of the providers that serve files. */
    names(): string[] {
        return [...this.#options.folders.keys()]
    }

    /** Answers a GET or HEAD for `/vendor/<name>/<file>` from the package's folders, or gives null. */
    serve(request: HttpRequest, path: string): HttpResponse | null {
        if (!path.startsWith('/vendor/')) return null
        let decoded: string
        try {
            decoded = decodeURIComponent(path)
        } catch {
            return null
        }
        const [name = '', ...rest] = decoded.slice('/vendor/'.length).split('/')
        const found = this.#find(name, rest.join('/'))
        if (found === null) return null
        const current = request.url.searchParams.get('id') === this.#hash(found)
        return file(found).header('cache-control', current ? immutable : revalidated)
    }

    /** The link to a package's file: `/vendor/billing/portal.js?id=3f2a…`, under ASSET_URL when it is set. */
    url(name: string, path: string): string {
        const call = `vendorAsset(${JSON.stringify(name)}, ${JSON.stringify(path)})`
        const folders = this.#options.folders.get(name)
        if (folders === undefined) {
            const names = this.names()
            throw new MimarError(
                'E_UNKNOWN_VENDOR_ASSETS',
                `${call}: no provider serves assets named "${name}". ${
                    names.length === 0
                        ? 'None does: a package serves its built files with app.routing().assets(folder) in its provider.'
                        : `These do: ${names.join(', ')}.`
                }`,
            )
        }
        const relative = path.replace(/^\/+/, '')
        if (relative === '' || relative.includes('\0') || isHiddenPath(relative) || relative.split('/').includes('..')) {
            throw new MimarError(
                'E_INVALID_VENDOR_ASSET',
                `${call}: name the file by its path inside the package's folder, such as app.js or images/logo.svg, without .. or a hidden segment.`,
            )
        }
        const { publicDirectory } = this.#options
        const replaced = publicDirectory === null ? null : inside(join(publicDirectory, 'vendor', name), relative)
        const found = replaced ?? this.#find(name, relative)
        if (found === null) {
            throw new MimarError(
                'E_VENDOR_ASSET_NOT_FOUND',
                `${call}: the "${name}" provider serves no file ${relative} (it serves ${folders.join(', ')}). Build the package's assets, or check the file's name.`,
            )
        }
        const base = this.#options.assetUrl?.replace(/\/+$/, '') ?? ''
        const encoded = relative.split('/').map(encodeURIComponent).join('/')
        return `${base}/vendor/${encodeURIComponent(name)}/${encoded}?id=${this.#hash(found)}`
    }

    #find(name: string, relative: string): string | null {
        for (const folder of this.#options.folders.get(name) ?? []) {
            const found = inside(folder, relative)
            if (found !== null) return found
        }
        return null
    }

    #hash(path: string): string {
        const known = this.#options.watch ? undefined : this.#hashes.get(path)
        if (known !== undefined) return known
        const hash = createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)
        this.#hashes.set(path, hash)
        return hash
    }
}

/**
 * The link to a file a package serves under /vendor/<name>/, with a hash of its content:
 * `vendorAsset('billing', 'portal.css')` gives `/vendor/billing/portal.css?id=3f2a…`.
 */
export function vendorAsset(name: string, path: string): string {
    return scope('vendorAsset()').app.resolve(VendorAssets).url(name, path)
}
