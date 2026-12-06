// `storage.fake('public')`: the disk replaced by one in memory for the rest of the test, with assertions.
import assert from 'node:assert/strict'
import { Disk, type DiskOptions } from './disk.ts'
import type { MemoryDisk } from './memory.ts'
import { directoryPath, filePath } from './path.ts'

/** A disk kept in memory for a test. Its assertions read it directly, so they need no `await`. */
export class FakeDisk extends Disk {
    readonly #memory: MemoryDisk

    constructor(options: DiskOptions & { readonly driver: MemoryDisk }) {
        super(options)
        this.#memory = options.driver
    }

    #summary(directory = ''): string {
        const files = this.#memory.listing(directory, true).files
        return files.length === 0
            ? 'The disk is empty.'
            : `The disk holds: ${files.slice(0, 20).join(', ')}${files.length > 20 ? ', …' : ''}.`
    }

    /** Fails unless every file exists; with `contents`, unless the (one) file holds exactly that text. */
    assertExists(paths: string | readonly string[], contents?: string): this {
        for (const path of typeof paths === 'string' ? [paths] : paths) {
            const file = filePath(path)
            const bytes = this.#memory.contents(file)
            if (bytes === null) assert.fail(`Expected ${file} on the ${this.name} disk, but it is not there. ${this.#summary()}`)
            if (contents !== undefined) {
                assert.equal(
                    new TextDecoder().decode(bytes),
                    contents,
                    `${file} on the ${this.name} disk does not hold the expected contents.`,
                )
            }
        }
        return this
    }

    /** Fails if any of the files exists. */
    assertMissing(paths: string | readonly string[]): this {
        for (const path of typeof paths === 'string' ? [paths] : paths) {
            const file = filePath(path)
            if (this.#memory.contents(file) !== null) assert.fail(`Expected no ${file} on the ${this.name} disk, but it is there.`)
        }
        return this
    }

    /** Fails unless the folder holds `count` files (directly, or anywhere below it with `recursive`). */
    assertCount(directory: string, count: number, recursive = false): this {
        const folder = directoryPath(directory)
        const files = this.#memory.listing(folder, recursive).files
        if (files.length !== count) {
            assert.fail(
                `Expected ${count} file${count === 1 ? '' : 's'} in ${folder || 'the root'} of the ${this.name} disk, found ${files.length}${files.length === 0 ? '' : `: ${files.join(', ')}`}.`,
            )
        }
        return this
    }

    /** Fails unless the folder holds nothing. */
    assertDirectoryEmpty(directory = ''): this {
        const folder = directoryPath(directory)
        const { files, directories } = this.#memory.listing(folder, true)
        if (files.length > 0 || directories.length > 0)
            assert.fail(`Expected ${folder || 'the root'} of the ${this.name} disk to be empty. ${this.#summary(folder)}`)
        return this
    }
}
