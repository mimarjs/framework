import { Disk, type DiskOptions } from './disk.ts';
import type { MemoryDisk } from './memory.ts';
/** A disk kept in memory for a test. Its assertions read it directly, so they need no `await`. */
export declare class FakeDisk extends Disk {
    #private;
    constructor(options: DiskOptions & {
        readonly driver: MemoryDisk;
    });
    /** Fails unless every file exists; with `contents`, unless the (one) file holds exactly that text. */
    assertExists(paths: string | readonly string[], contents?: string): this;
    /** Fails if any of the files exists. */
    assertMissing(paths: string | readonly string[]): this;
    /** Fails unless the folder holds `count` files (directly, or anywhere below it with `recursive`). */
    assertCount(directory: string, count: number, recursive?: boolean): this;
    /** Fails unless the folder holds nothing. */
    assertDirectoryEmpty(directory?: string): this;
}
