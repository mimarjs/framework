// The disk driver conformance suite: every driver, built-in or custom, passes the same tests. Each test works in a
// folder of its own, so the suite can run against a disk that already holds files, such as a shared bucket.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { describe, test } from 'node:test'
import type { DiskDriver } from '../../storage/index.ts'

export interface DiskConformanceOptions {
    /** Whether the driver records the type a file was written with (S3 does; a folder on disk does not). */
    keepsContentType?: boolean
    /** How large the streamed file is, in bytes. Default 3 MB: larger than one chunk of any stream. */
    streamSize?: number
}

function bytes(text: string): Uint8Array {
    return new TextEncoder().encode(text)
}

async function text(stream: ReadableStream<Uint8Array>): Promise<string> {
    return new TextDecoder().decode(await new Response(stream).arrayBuffer())
}

/** A stream of `size` random bytes in chunks of 64 KB, and the SHA-256 of what it sends. */
function randomStream(size: number): { stream: ReadableStream<Uint8Array>; digest: () => string } {
    const hash = createHash('sha256')
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
            if (sent >= size) return controller.close()
            const chunk = randomBytes(Math.min(65_536, size - sent))
            hash.update(chunk)
            sent += chunk.byteLength
            controller.enqueue(new Uint8Array(chunk))
        },
    })
    return { stream, digest: () => hash.digest('hex') }
}

/** Runs the disk driver conformance suite: `testDiskDriver('dropbox', () => new DropboxDisk(…))`. */
export function testDiskDriver(name: string, factory: () => DiskDriver | Promise<DiskDriver>, options: DiskConformanceOptions = {}): void {
    describe(`disk driver: ${name}`, () => {
        const folder = () => `conformance-${randomUUID().slice(0, 8)}`
        const type = { contentType: 'text/plain' }

        test('put writes a file, read gives it back, stat describes it, and a second put replaces it', async () => {
            const disk = await factory()
            const path = `${folder()}/notes.txt`
            await disk.put(path, bytes('hello world'), type)
            const read = await disk.read(path)
            assert.ok(read !== null)
            assert.equal(await text(read.body), 'hello world')
            const stat = await disk.stat(path)
            assert.equal(stat?.size, 11)
            assert.ok(stat!.lastModified instanceof Temporal.Instant)
            if (options.keepsContentType === true) assert.equal(stat!.contentType, 'text/plain')
            await disk.put(path, bytes('bye'), type)
            assert.equal(await text((await disk.read(path))!.body), 'bye')
            assert.equal((await disk.stat(path))?.size, 3)
        })

        test('a missing file reads and stats as null, and deleting it is not an error', async () => {
            const disk = await factory()
            const path = `${folder()}/missing.txt`
            assert.equal(await disk.read(path), null)
            assert.equal(await disk.stat(path), null)
            await disk.delete(path)
        })

        test('a range reads only the bytes asked for, and stat still gives the whole size', async () => {
            const disk = await factory()
            const path = `${folder()}/range.txt`
            await disk.put(path, bytes('hello world'), type)
            const read = await disk.read(path, { start: 2, end: 5 })
            assert.equal(await text(read!.body), 'llo ')
            assert.equal(read!.stat.size, 11)
            assert.equal(await text((await disk.read(path, { start: 10, end: 10 }))!.body), 'd')
        })

        test('an empty file is a file', async () => {
            const disk = await factory()
            const path = `${folder()}/empty.txt`
            await disk.put(path, new Uint8Array(), type)
            assert.equal((await disk.stat(path))?.size, 0)
            assert.equal(await text((await disk.read(path))!.body), '')
        })

        test('a stream larger than any chunk is written whole', async () => {
            const disk = await factory()
            const path = `${folder()}/large.bin`
            const size = options.streamSize ?? 3 * 1024 * 1024
            const source = randomStream(size)
            await disk.put(path, source.stream, { contentType: 'application/octet-stream' })
            const read = await disk.read(path)
            const hash = createHash('sha256')
            for await (const chunk of read!.body) hash.update(chunk)
            assert.equal(hash.digest('hex'), source.digest())
            assert.equal((await disk.stat(path))?.size, size)
        })

        test('delete removes a file and leaves its neighbours', async () => {
            const disk = await factory()
            const base = folder()
            await disk.put(`${base}/a.txt`, bytes('a'), type)
            await disk.put(`${base}/b.txt`, bytes('b'), type)
            await disk.delete(`${base}/a.txt`)
            assert.equal(await disk.stat(`${base}/a.txt`), null)
            assert.ok((await disk.stat(`${base}/b.txt`)) !== null)
        })

        test('copy and move: true when the source exists, replacing the target; false when it does not', async () => {
            const disk = await factory()
            const base = folder()
            await disk.put(`${base}/source.txt`, bytes('original'), type)
            await disk.put(`${base}/target.txt`, bytes('old'), type)
            assert.equal(await disk.copy(`${base}/source.txt`, `${base}/target.txt`), true)
            assert.equal(await text((await disk.read(`${base}/target.txt`))!.body), 'original')
            assert.equal(await disk.copy(`${base}/source.txt`, `${base}/deep/er/copy.txt`), true)
            assert.equal(await text((await disk.read(`${base}/deep/er/copy.txt`))!.body), 'original')
            assert.equal(await disk.move(`${base}/source.txt`, `${base}/moved/here.txt`), true)
            assert.equal(await disk.stat(`${base}/source.txt`), null)
            assert.equal(await text((await disk.read(`${base}/moved/here.txt`))!.body), 'original')
            assert.equal(await disk.copy(`${base}/nothing.txt`, `${base}/x.txt`), false)
            assert.equal(await disk.move(`${base}/nothing.txt`, `${base}/x.txt`), false)
            assert.equal(await disk.stat(`${base}/x.txt`), null)
        })

        test('list gives the files and folders in a folder, or everything below it, sorted, as paths from the root', async () => {
            const disk = await factory()
            const base = folder()
            for (const path of ['b.txt', 'a.txt', 'docs/one.txt', 'docs/deep/two.txt', 'images/x.png']) {
                await disk.put(`${base}/${path}`, bytes(path), type)
            }
            assert.deepEqual(await disk.list(base, false), {
                files: [`${base}/a.txt`, `${base}/b.txt`],
                directories: [`${base}/docs`, `${base}/images`],
            })
            assert.deepEqual(await disk.list(base, true), {
                files: [`${base}/a.txt`, `${base}/b.txt`, `${base}/docs/deep/two.txt`, `${base}/docs/one.txt`, `${base}/images/x.png`],
                directories: [`${base}/docs`, `${base}/docs/deep`, `${base}/images`],
            })
            assert.deepEqual(await disk.list(`${base}/docs`, false), {
                files: [`${base}/docs/one.txt`],
                directories: [`${base}/docs/deep`],
            })
            assert.deepEqual(await disk.list(`${base}/nowhere`, true), { files: [], directories: [] })
        })

        test('makeDirectory makes a folder that lists while empty; deleteDirectory removes a folder and all in it', async () => {
            const disk = await factory()
            const base = folder()
            await disk.makeDirectory(`${base}/empty`)
            assert.deepEqual((await disk.list(base, false)).directories, [`${base}/empty`])
            assert.deepEqual((await disk.list(base, false)).files, [])
            await disk.put(`${base}/full/a.txt`, bytes('a'), type)
            await disk.put(`${base}/full/sub/b.txt`, bytes('b'), type)
            await disk.put(`${base}/fullness.txt`, bytes('stays'), type)
            await disk.deleteDirectory(`${base}/full`)
            assert.equal(await disk.stat(`${base}/full/a.txt`), null)
            assert.equal(await disk.stat(`${base}/full/sub/b.txt`), null)
            assert.ok((await disk.stat(`${base}/fullness.txt`)) !== null, 'a file that only starts with the folder name stays')
            await disk.deleteDirectory(`${base}/never-made`)
        })

        test('names with spaces, plus signs, percent signs and other scripts round-trip', async () => {
            const disk = await factory()
            const base = folder()
            const names = ['with space.txt', 'plus+sign.txt', '100%.txt', 'ملف.txt', 'файл (1).txt', 'emoji-😀.txt', "quote's.txt"]
            for (const name of names) await disk.put(`${base}/${name}`, bytes(name), type)
            for (const name of names) assert.equal(await text((await disk.read(`${base}/${name}`))!.body), name)
            assert.deepEqual((await disk.list(base, false)).files, names.map((name) => `${base}/${name}`).sort())
        })
    })
}
