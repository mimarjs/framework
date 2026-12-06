// The storage types: what reads give, what writes take, the fake's assertions, and a driver's contract.
import type { HttpResponse } from '../../src/http/index.ts'
import {
    type Disk,
    type DiskDriver,
    type DiskDriverFactory,
    type FakeDisk,
    MemoryDisk,
    storage,
    type TemporaryUploadUrl,
} from '../../src/storage/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'

interface Settings {
    theme: string
}

async function check() {
    const disk = storage.disk('s3')
    assertTrue<Equal<typeof disk, Disk>>()
    assertTrue<Equal<Awaited<ReturnType<typeof storage.get>>, Uint8Array | null>>()
    const settings = await storage.json<Settings>('settings.json')
    assertTrue<Equal<typeof settings, Settings | null>>()
    assertTrue<Equal<Awaited<ReturnType<typeof storage.lastModified>>, Temporal.Instant>>()
    assertTrue<Equal<Awaited<ReturnType<typeof storage.response>>, HttpResponse<null>>>()
    assertTrue<Equal<Awaited<ReturnType<typeof storage.temporaryUploadUrl>>, TemporaryUploadUrl>>()

    await storage.put('a.txt', 'text')
    await storage.put('a.bin', new Uint8Array([1]))
    await storage.put('a.blob', new Blob(['x'], { type: 'text/plain' }))
    await storage.put('a.stream', new Blob(['x']).stream(), { contentType: 'text/plain' })
    // @ts-expect-error a file is text, bytes, a Blob or a stream, not an object
    await storage.put('a.json', { theme: 'dark' })
    await storage.temporaryUrl('a.txt', '15 minutes', { download: 'a.txt' })
    // @ts-expect-error durations are typed
    await storage.temporaryUrl('a.txt', '15 mins')

    const fake: FakeDisk = storage.fake('public')
    const chained: FakeDisk = fake.assertExists('a.png').assertMissing(['b.png']).assertCount('avatars', 1).assertDirectoryEmpty('tmp')
    void chained

    const factory: DiskDriverFactory = (context) => new MemoryDisk({ clock: context.clock })
    const driver: DiskDriver = factory({
        name: 'x',
        config: { driver: 'memory' },
        basePath: '/',
        clock: { now: () => Temporal.Now.instant() },
    })
    void driver
}

void check
