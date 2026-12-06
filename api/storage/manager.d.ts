import type { StorageConfig } from '../config/index.ts';
import { MimarError } from '../errors/index.ts';
import { type HttpRequest, type HttpResponse, type UploadedFile, UploadedFileStore } from '../http/index.ts';
import type { Clock, Frozen } from '../support/index.ts';
import { Disk } from './disk.ts';
import type { DiskDriverFactory } from './driver.ts';
import { FakeDisk } from './fake.ts';
/** A disk name the configuration does not list. */
export declare class UnknownDiskError extends MimarError {
    constructor(name: string, known: readonly string[]);
}
export interface StorageManagerOptions {
    readonly config: Frozen<StorageConfig>;
    readonly basePath: string;
    readonly clock: Clock;
    /** The application's URL (APP_URL): signed temporary URLs start from it. */
    readonly appUrl: string;
    readonly drivers?: ReadonlyMap<string, DiskDriverFactory>;
}
export declare class StorageManager {
    #private;
    static readonly builtInDrivers: readonly string[];
    readonly config: Frozen<StorageConfig>;
    constructor(options: StorageManagerOptions);
    /** Whether `driver` is one this manager can build a disk with. */
    static knows(driver: string, drivers: ReadonlyMap<string, unknown>): boolean;
    /** The configured disk names. */
    names(): string[];
    /** The disk `name`, or the default one (FILESYSTEM_DISK). A faked disk while a test fakes it. */
    disk(name?: string): Disk;
    /**
     * Replaces a disk (default the default one) with an empty one in memory until the application ends, which in a
     * test is the end of the test. Each call starts empty. Its temporary URLs are signed by the application, which
     * answers them, whatever the real disk's driver.
     */
    fake(name?: string): FakeDisk;
    /**
     * Answers a GET or HEAD for a disk file the application serves, or gives null: a file of a `serve: 'public'` disk at
     * its URL's path (`/storage/…`), or a signed temporary URL of a disk that serves its files (`/_storage/<disk>/…`).
     */
    serve(request: HttpRequest, path: string): Promise<HttpResponse | null>;
}
/** `file.store()` for uploaded files: the storage module's side of the bridge the HTTP module declares. */
export declare class DiskUploadedFileStore extends UploadedFileStore {
    #private;
    constructor(manager: () => StorageManager);
    store(file: UploadedFile, directory: string, name: string, disk: string | null): Promise<string>;
}
