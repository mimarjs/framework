// The s3 driver against tests/fixtures/s3.ts, a fake S3 that checks every signature: the conformance suite (also with a
// prefix inside the bucket, and with listings split into pages), multipart uploads, S3's errors, presigned URLs and
// public URLs. With TEST_S3_URL (an S3 emulator, such as CI's) the conformance suite also runs against it.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { type DiskConfig, S3Disk, StorageError } from '../../src/storage/index.ts'
import { testDiskDriver } from '../../src/testing/conformance/index.ts'
import { TestClock } from '../../src/time/index.ts'
import { collectGarbage } from '../fixtures/gc.ts'
import { FakeS3, s3Credentials, s3Region } from '../fixtures/s3.ts'

let fake: FakeS3
let paged: FakeS3
before(async () => {
    fake = await FakeS3.start()
    paged = await FakeS3.start({ maxKeys: 2, minPartSize: 1024 * 1024 })
})
after(async () => {
    await fake.close()
    await paged.close()
})

function disk(server: FakeS3, options: { root?: string; partSize?: number; clock?: TestClock; url?: string } = {}) {
    return new S3Disk({
        name: 's3',
        bucket: 'mimar-test',
        region: s3Region,
        credentials: s3Credentials,
        endpoint: server.endpoint,
        usePathStyleEndpoint: true,
        clock: options.clock ?? new TestClock(),
        partSize: options.partSize ?? 1024 * 1024,
        ...(options.root === undefined ? {} : { root: options.root }),
        ...(options.url === undefined ? {} : { url: options.url }),
    })
}

testDiskDriver('s3 (fake)', () => disk(fake), { keepsContentType: true })
testDiskDriver('s3 (fake, a prefix in the bucket)', () => disk(fake, { root: 'tenants/acme' }), { keepsContentType: true })
testDiskDriver('s3 (fake, listings in pages of two)', () => disk(paged), { keepsContentType: true })

const emulator = process.env.TEST_S3_URL
if (emulator !== undefined) {
    const emulated = () =>
        new S3Disk({
            name: 's3',
            bucket: 'mimar-test',
            region: 'us-east-1',
            credentials: { accessKeyId: 'mimar', secretAccessKey: 'mimar-secret' },
            endpoint: emulator,
            usePathStyleEndpoint: true,
            clock: new TestClock(),
            partSize: 5 * 1024 * 1024,
        })
    before(async () => {
        // The bucket may exist from an earlier run; making it again is refused, which is fine.
        await fetch(`${emulator}/mimar-test`, { method: 'PUT' }).then((response) => response.body?.cancel())
    })
    testDiskDriver('s3 (emulator)', emulated, { keepsContentType: true, streamSize: 12 * 1024 * 1024 })
}

describe('the s3 driver', () => {
    test('a stream larger than one part goes up as a multipart upload, part by part, and arrives whole', async () => {
        const s3 = disk(fake, { partSize: 1024 * 1024 })
        const before = fake.requests.length
        const data = new Uint8Array(2.5 * 1024 * 1024).map((_, index) => index % 251)
        await s3.put('big/file.bin', new Blob([data]).stream(), { contentType: 'application/octet-stream' })
        const sent = fake.requests.slice(before).map((request) => `${request.method} ${[...request.query.keys()].join(',')}`)
        assert.deepEqual(sent, [
            'POST uploads',
            'PUT partNumber,uploadId',
            'PUT partNumber,uploadId',
            'PUT partNumber,uploadId',
            'POST uploadId',
        ])
        const read = await s3.read('big/file.bin')
        assert.deepEqual(new Uint8Array(await new Response(read!.body).arrayBuffer()), data)
    })

    test('a failed part aborts the upload and rejects with what S3 said', async () => {
        const s3 = disk(fake, { partSize: 1024 * 1024 })
        fake.failNext(500, 'InternalError', 'We encountered an internal error.', (request) => request.query.get('partNumber') === '2')
        const before = fake.requests.length
        await assert.rejects(
            s3.put('big/failed.bin', new Blob([new Uint8Array(3 * 1024 * 1024)]).stream(), { contentType: 'application/octet-stream' }),
            {
                code: 'E_STORAGE_S3',
                message: 'The s3 disk could not write big/failed.bin: S3 answered 500 InternalError: We encountered an internal error..',
            },
        )
        assert.equal(fake.requests.slice(before).at(-1)?.method, 'DELETE', 'the upload was aborted')
        assert.equal(await s3.stat('big/failed.bin'), null)
    })

    test("S3's errors name the disk, the action, the path and S3's code", async () => {
        const s3 = disk(fake)
        fake.failNext(403, 'AccessDenied', 'Access Denied')
        await assert.rejects(s3.put('private/a.txt', new TextEncoder().encode('a'), { contentType: 'text/plain' }), {
            message: 'The s3 disk could not write private/a.txt: S3 answered 403 AccessDenied: Access Denied.',
        })
        const wrong = new S3Disk({
            name: 'archive',
            bucket: 'b',
            region: s3Region,
            credentials: { accessKeyId: 'AKIDFAKES3', secretAccessKey: 'wrong' },
            endpoint: fake.endpoint,
            usePathStyleEndpoint: true,
            clock: new TestClock(),
        })
        await assert.rejects(wrong.stat('a.txt'), {
            code: 'E_STORAGE_S3',
            message: /^The archive disk could not read a\.txt: S3 answered 403/,
        })
        const unreachable = new S3Disk({
            name: 's3',
            bucket: 'b',
            region: s3Region,
            credentials: s3Credentials,
            endpoint: 'http://127.0.0.1:9',
            usePathStyleEndpoint: true,
            clock: new TestClock(),
        })
        await assert.rejects(unreachable.stat('a.txt'), {
            code: 'E_STORAGE_S3',
            message: /^The s3 disk could not read a\.txt: S3 could not be reached/,
        })
    })

    test('a file read after a garbage collection is all there, whole or a range', async () => {
        // Fetch cancels the unread body of a Response that is collected, so the body read() gives keeps its Response.
        const s3 = disk(fake)
        await s3.put('collected/file.txt', new TextEncoder().encode('kept until read'), { contentType: 'text/plain' })
        const whole = await s3.read('collected/file.txt')
        const range = await s3.read('collected/file.txt', { start: 5, end: 9 })
        await collectGarbage()
        assert.equal(await new Response(whole!.body).text(), 'kept until read')
        assert.equal(await new Response(range!.body).text(), 'until')
    })

    test('a presigned URL reads the file until it expires, and can name a download', async () => {
        const clock = new TestClock()
        const s3 = disk(fake, { clock })
        await s3.put('reports/q3 final.pdf', new TextEncoder().encode('%PDF'), { contentType: 'application/pdf' })
        const url = await s3.temporaryUrl('reports/q3 final.pdf', clock.now().add({ minutes: 15 }), {})
        const response = await fetch(url)
        assert.equal(response.status, 200)
        assert.equal(await response.text(), '%PDF')
        const named = await s3.temporaryUrl('reports/q3 final.pdf', clock.now().add({ minutes: 15 }), { download: 'Q3 report.pdf' })
        assert.match(new URL(named).searchParams.get('response-content-disposition') ?? '', /^attachment; filename="Q3 report\.pdf"/)
        assert.equal((await fetch(named)).status, 200)
        fake.now = () => Temporal.Now.instant().add({ minutes: 16 })
        try {
            assert.equal((await fetch(url)).status, 403)
        } finally {
            fake.now = () => Temporal.Now.instant()
        }
        await assert.rejects(s3.temporaryUrl('a.txt', clock.now().add({ hours: 192 }), {}), {
            code: 'E_STORAGE_TEMPORARY_URL',
            message: 'S3 signs URLs that work for 1 second to 7 days, not 691200 seconds.',
        })
    })

    test('a presigned upload URL takes a PUT with the headers it gives, and refuses another content type', async () => {
        const clock = new TestClock()
        const s3 = disk(fake, { clock })
        const upload = await s3.temporaryUploadUrl('uploads/avatar.png', clock.now().add({ minutes: 5 }), { contentType: 'image/png' })
        assert.deepEqual(upload.headers, { 'content-type': 'image/png' })
        const refused = await fetch(upload.url, { method: 'PUT', headers: { 'content-type': 'text/html' }, body: '<script>' })
        assert.equal(refused.status, 403)
        const accepted = await fetch(upload.url, { method: 'PUT', headers: upload.headers, body: new Uint8Array([137, 80, 78, 71]) })
        assert.equal(accepted.status, 200)
        assert.deepEqual((await s3.stat('uploads/avatar.png'))?.contentType, 'image/png')
    })

    test('public URLs: the bucket path, a virtual-hosted bucket, or a CDN in front, with each segment encoded', () => {
        assert.equal(disk(fake).url('a b/c+d.txt'), `${fake.endpoint}/mimar-test/a%20b/c%2Bd.txt`)
        assert.equal(disk(fake, { root: 'tenants/acme' }).url('a.txt'), `${fake.endpoint}/mimar-test/tenants/acme/a.txt`)
        assert.equal(disk(fake, { url: 'https://cdn.example.com/' }).url('a b.txt'), 'https://cdn.example.com/a%20b.txt')
        const aws = new S3Disk({ name: 's3', bucket: 'photos', region: 'eu-west-1', credentials: s3Credentials, clock: new TestClock() })
        assert.equal(aws.url('2026/cat.jpg'), 'https://photos.s3.eu-west-1.amazonaws.com/2026/cat.jpg')
    })

    test('a disk without a bucket or credentials says which setting is missing', () => {
        const base: DiskConfig = { driver: 's3', bucket: 'b', key: 'k', secret: 's' }
        assert.equal(S3Disk.problem('s3', base), null)
        assert.equal(
            S3Disk.problem('s3', { ...base, bucket: null }),
            'The s3 disk uses S3 but names no bucket. Set AWS_BUCKET, or bucket in its settings.',
        )
        assert.equal(
            S3Disk.problem('backups', { ...base, secret: '' }),
            'The backups disk uses S3 but has no credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or key and secret in its settings.',
        )
        assert.throws(
            () => S3Disk.fromConfig('s3', { driver: 's3' }, new TestClock()),
            (error) => error instanceof StorageError && error.code === 'E_STORAGE_CONFIG',
        )
    })
})
