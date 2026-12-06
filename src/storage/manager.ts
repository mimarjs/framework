// Builds the disks by name, once each: `local` and `s3` built in, others registered with `app.storage().extend()`. It
// also answers the requests for disk files the application serves: a public disk's URL path, and signed temporary URLs.
import { isAbsolute, resolve } from 'node:path'
import type { StorageConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import {
    type HttpRequest,
    type HttpResponse,
    InvalidSignatureError,
    type UploadedFile,
    UploadedFileStore,
    verifySignedUrl,
} from '../http/index.ts'
import type { Clock, Frozen } from '../support/index.ts'
import { Disk } from './disk.ts'
import type { DiskConfig, DiskDriver, DiskDriverFactory } from './driver.ts'
import { FakeDisk } from './fake.ts'
import { LocalDisk } from './local.ts'
import { MemoryDisk } from './memory.ts'
import { filePath, joinPath, UnsafePathError } from './path.ts'
import { S3Disk } from './s3.ts'

/** A disk name the configuration does not list. */
export class UnknownDiskError extends MimarError {
    constructor(name: string, known: readonly string[]) {
        super('E_UNKNOWN_DISK', `There is no disk named "${name}". The disks are: ${known.join(', ')}. Add one in config/storage.ts.`)
    }
}

export interface StorageManagerOptions {
    readonly config: Frozen<StorageConfig>
    readonly basePath: string
    readonly clock: Clock
    /** The application's URL (APP_URL): signed temporary URLs start from it. */
    readonly appUrl: string
    readonly drivers?: ReadonlyMap<string, DiskDriverFactory>
}

function decodePath(path: string): string | null {
    try {
        return path
            .split('/')
            .map((segment) => decodeURIComponent(segment))
            .join('/')
    } catch {
        return null
    }
}

export class StorageManager {
    static readonly builtInDrivers: readonly string[] = ['local', 's3']

    readonly config: Frozen<StorageConfig>
    readonly #options: StorageManagerOptions
    readonly #drivers: ReadonlyMap<string, DiskDriverFactory>
    readonly #disks = new Map<string, Disk>()
    readonly #fakes = new Map<string, FakeDisk>()

    constructor(options: StorageManagerOptions) {
        this.config = options.config
        this.#options = options
        this.#drivers = options.drivers ?? new Map()
    }

    /** Whether `driver` is one this manager can build a disk with. */
    static knows(driver: string, drivers: ReadonlyMap<string, unknown>): boolean {
        return StorageManager.builtInDrivers.includes(driver) || drivers.has(driver)
    }

    /** The configured disk names. */
    names(): string[] {
        return Object.keys(this.config.disks).sort()
    }

    #config(name: string): Frozen<DiskConfig> {
        const config = this.config.disks[name]
        if (config === undefined) throw new UnknownDiskError(name, this.names())
        return config
    }

    /** The disk `name`, or the default one (FILESYSTEM_DISK). A faked disk while a test fakes it. */
    disk(name: string = this.config.default): Disk {
        const fake = this.#fakes.get(name)
        if (fake !== undefined) return fake
        const existing = this.#disks.get(name)
        if (existing !== undefined) return existing
        const config = this.#config(name)
        const disk = new Disk({
            name,
            driver: this.#driver(name, config),
            config,
            clock: this.#options.clock,
            appUrl: this.#options.appUrl,
        })
        this.#disks.set(name, disk)
        return disk
    }

    #driver(name: string, config: Frozen<DiskConfig>): DiskDriver {
        const registered = this.#drivers.get(config.driver)
        const context = { name, config, basePath: this.#options.basePath, clock: this.#options.clock }
        if (registered !== undefined) return registered(context)
        if (config.driver === 'local') {
            const root = config.root ?? `storage/app/${name}`
            return new LocalDisk({ root: isAbsolute(root) ? root : resolve(this.#options.basePath, root), url: config.url ?? null })
        }
        if (config.driver === 's3') return S3Disk.fromConfig(name, config, this.#options.clock)
        throw new MimarError(
            'E_UNKNOWN_DRIVER',
            `The ${name} disk uses the driver "${config.driver}", which is not a storage driver. Use local or s3, or register one with app.storage().extend().`,
        )
    }

    /**
     * Replaces a disk (default the default one) with an empty one in memory until the application ends, which in a
     * test is the end of the test. Each call starts empty. Its temporary URLs are signed by the application, which
     * answers them, whatever the real disk's driver.
     */
    fake(name: string = this.config.default): FakeDisk {
        const real = this.#config(name)
        // A fake has no S3 to presign its temporary URLs, so the application signs and answers them, as for `local`.
        const config = real.serve === 'public' || real.serve === 'signed' ? real : Object.freeze({ ...real, serve: 'signed' as const })
        const memory = new MemoryDisk({ clock: this.#options.clock, url: config.url ?? null })
        const fake = new FakeDisk({ name, driver: memory, config, clock: this.#options.clock, appUrl: this.#options.appUrl })
        this.#fakes.set(name, fake)
        return fake
    }

    /**
     * Answers a GET or HEAD for a disk file the application serves, or gives null: a file of a `serve: 'public'` disk at
     * its URL's path (`/storage/…`), or a signed temporary URL of a disk that serves its files (`/_storage/<disk>/…`).
     */
    async serve(request: HttpRequest, path: string): Promise<HttpResponse | null> {
        if (path.startsWith('/_storage/')) {
            const [encodedDisk = '', ...rest] = path.slice('/_storage/'.length).split('/')
            const name = decodePath(encodedDisk)
            const config = name === null ? undefined : (this.#fakes.get(name)?.config ?? this.config.disks[name])
            if (name === null || config === undefined || (config.serve !== 'signed' && config.serve !== 'public')) return null
            if (!verifySignedUrl(request.url)) throw new InvalidSignatureError()
            const file = this.#servable(rest.join('/'))
            if (file === null) return null
            const download = request.url.searchParams.get('download')
            const response = await this.disk(name).response(file, download === null ? {} : { download })
            return response.header('cache-control', 'private, no-store')
        }
        for (const [name, config] of Object.entries(this.config.disks)) {
            if (config.serve !== 'public' || typeof config.url !== 'string' || !URL.canParse(config.url)) continue
            const prefix = new URL(config.url).pathname.replace(/\/+$/, '')
            if (prefix === '' || !path.startsWith(`${prefix}/`)) continue
            const file = this.#servable(path.slice(prefix.length + 1))
            if (file === null) return null
            const disk = this.disk(name)
            if (!(await disk.exists(file))) return null
            return (await disk.response(file)).header('cache-control', 'public, max-age=3600')
        }
        return null
    }

    #servable(encoded: string): string | null {
        const decoded = decodePath(encoded)
        if (decoded === null) return null
        try {
            return filePath(decoded)
        } catch (error) {
            if (error instanceof UnsafePathError) return null
            throw error
        }
    }
}

/** `file.store()` for uploaded files: the storage module's side of the bridge the HTTP module declares. */
export class DiskUploadedFileStore extends UploadedFileStore {
    readonly #manager: () => StorageManager

    constructor(manager: () => StorageManager) {
        super()
        this.#manager = manager
    }

    async store(file: UploadedFile, directory: string, name: string, disk: string | null): Promise<string> {
        const path = joinPath(directory, name)
        return this.#manager()
            .disk(disk ?? undefined)
            .putFileAs(directory, file, path.slice(path.lastIndexOf('/') + 1))
    }
}
