// A large file streams to a disk in constant memory: the local driver pipes it to a file, the s3 driver sends it one
// part at a time. The size is MIMAR_STREAM_TEST_MB megabytes (default 512); memory must stay far below it.
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { type DiskDriver, LocalDisk, S3Disk } from '../../src/storage/index.ts'
import { TestClock } from '../../src/time/index.ts'
import { FakeS3, s3Credentials, s3Region } from '../fixtures/s3.ts'

const megabytes = Number(process.env.MIMAR_STREAM_TEST_MB ?? 512)
const size = megabytes * 1024 * 1024
/**
 * How much memory may grow while the file streams, the fake S3 in this process included. A disk that buffered the
 * default 512 MB would grow by more than 500 MB; a 3 GB stream to the fake S3 peaked at 171 MB.
 */
const budget = 256 * 1024 * 1024

let fake: FakeS3
before(async () => {
    fake = await FakeS3.start({ discardBodies: true })
})
after(async () => {
    await fake.close()
})

/** Streams `size` bytes into `disk`, and gives the most memory grew by while it did. */
async function peakGrowth(disk: DiskDriver, path: string): Promise<number> {
    const chunk = new Uint8Array(1024 * 1024).fill(42)
    const used = () => {
        const memory = process.memoryUsage()
        return memory.heapUsed + memory.arrayBuffers
    }
    globalThis.gc?.()
    const start = used()
    let peak = 0
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
            peak = Math.max(peak, used() - start)
            if (sent >= size) return controller.close()
            sent += chunk.byteLength
            controller.enqueue(chunk.slice())
        },
    })
    await disk.put(path, stream, { contentType: 'application/octet-stream' })
    return peak
}

test(`a ${megabytes} MB stream goes to a local disk in constant memory`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'mimar-stream-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const growth = await peakGrowth(new LocalDisk({ root }), 'large.bin')
    assert.equal((await stat(join(root, 'large.bin'))).size, size)
    assert.ok(growth < budget, `memory grew by ${Math.round(growth / 1024 / 1024)} MB`)
})

test(`a ${megabytes} MB stream goes to S3 in parts of 8 MB, in constant memory`, async () => {
    const disk = new S3Disk({
        name: 's3',
        bucket: 'mimar-test',
        region: s3Region,
        credentials: s3Credentials,
        endpoint: fake.endpoint,
        usePathStyleEndpoint: true,
        clock: new TestClock(),
    })
    const growth = await peakGrowth(disk, 'large.bin')
    assert.equal(fake.objects.get('mimar-test/large.bin')?.size, size)
    assert.equal(fake.requests.filter((request) => request.query.has('partNumber')).length, Math.ceil(size / (8 * 1024 * 1024)))
    assert.ok(growth < budget, `memory grew by ${Math.round(growth / 1024 / 1024)} MB`)
})
