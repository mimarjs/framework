// Storage in an application: the default disk through `storage`, the public disk served at /storage, Range responses,
// downloads, signed temporary URLs of the private disk, uploaded files that store themselves, the fake, drivers
// registered by a provider, the tracing channel, and the startup checks.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { defineProvider, StartupError } from 'mimarjs'
import { generateKey } from 'mimarjs/crypt'
import { type HttpRequest, json } from 'mimarjs/http'
import { FileNotFoundError, MemoryDisk, type StorageOperationEvent, storage } from 'mimarjs/storage'
import { createTestApp, fakeFile, type TestApplication } from 'mimarjs/testing'
import { anyone, input, v } from 'mimarjs/validation'
import { setup } from '../fixtures/app/bootstrap.ts'

const root = mkdtempSync(join(tmpdir(), 'mimar-storage-'))
after(() => rmSync(root, { recursive: true, force: true }))
const env = { APP_KEY: generateKey(), LOG_CHANNEL: 'null', APP_URL: 'https://shop.test' }

const temporaryDisks = defineProvider({
    name: 'temporary-disks',
    config(config) {
        config.storage.disks.local!.root = join(root, 'private')
        config.storage.disks.public!.root = join(root, 'public')
        config.storage.disks.scratch = { driver: 'scratch' }
    },
    register(app) {
        app.storage().extend('scratch', (context) => new MemoryDisk({ clock: context.clock }))
    },
})

const Avatar = input({ avatar: v.file().required().image() }).authorize(anyone)

const application = setup
    .withProviders([temporaryDisks])
    .withRouting((routing) => {
        routing.api((route) => {
            route.post('/avatar', async (request: HttpRequest) => {
                const { avatar } = await request.validate(Avatar)
                return json({ path: await avatar.store('avatars', { disk: 'public' }) })
            })
            route.post('/avatar-as', async (request: HttpRequest) => {
                const { avatar } = await request.validate(Avatar)
                return json({ path: await avatar.storeAs('avatars', 'me.png') })
            })
            route.get('/media/{name}', (request: HttpRequest<{ name: string }>) =>
                storage.disk('public').response(`media/${request.param('name')}`),
            )
            route.get('/reports/{name}', (request: HttpRequest<{ name: string }>) =>
                storage.download(`reports/${request.param('name')}`, 'Q3 report.pdf'),
            )
            route.get('/link/{name}', async (request: HttpRequest<{ name: string }>) =>
                json({ url: await storage.temporaryUrl(`invoices/${request.param('name')}`, '5 minutes') }),
            )
        })
    })
    .create()

async function withApp(body: (app: TestApplication) => Promise<void>, extra: Record<string, string> = {}): Promise<void> {
    const instance = await createTestApp(application, { env: { ...env, ...extra } })
    try {
        await body(instance)
    } finally {
        await instance.app.close()
    }
}

const pathOf = (url: string) => {
    const parsed = new URL(url)
    return `${parsed.pathname}${parsed.search}`
}

describe('storage in an application', () => {
    test('the default disk (local) writes, reads and describes files, and FILESYSTEM_DISK chooses another', async () => {
        await withApp(async (app) =>
            app.app.scope(async () => {
                await storage.put('reports/2026.csv', 'a,b\n1,2\n')
                assert.equal(await storage.text('reports/2026.csv'), 'a,b\n1,2\n')
                assert.equal(await readFile(join(root, 'private', 'reports', '2026.csv'), 'utf8'), 'a,b\n1,2\n')
                assert.equal(await storage.size('reports/2026.csv'), 8)
                assert.equal(await storage.mimeType('reports/2026.csv'), 'text/csv')
                assert.ok((await storage.lastModified('reports/2026.csv')) instanceof Temporal.Instant)
                await storage.put('settings.json', JSON.stringify({ theme: 'dark' }))
                assert.deepEqual(await storage.json('settings.json'), { theme: 'dark' })
                assert.equal(await storage.get('nothing.txt'), null)
                await assert.rejects(
                    storage.getOrFail('nothing.txt'),
                    (error) => error instanceof FileNotFoundError && error.status === 404,
                )
                await assert.rejects(storage.size('nothing.txt'), {
                    code: 'E_FILE_NOT_FOUND',
                    message: 'The file nothing.txt does not exist on the local disk.',
                })
                await storage.copy('reports/2026.csv', 'reports/copy.csv')
                await storage.move('reports/copy.csv', 'archive/2026.csv')
                assert.deepEqual(await storage.allFiles('archive'), ['archive/2026.csv'])
                assert.ok(await storage.missing('reports/copy.csv'))
                const source = join(root, 'source.txt')
                await writeFile(source, 'from this machine')
                const stored = await storage.putFile('imports', source)
                assert.match(stored, /^imports\/[0-9a-f-]{36}\.txt$/)
                assert.equal(await storage.text(stored), 'from this machine')
                assert.equal(await storage.path('archive/2026.csv'), join(root, 'private', 'archive', '2026.csv'))
                await storage.delete(['archive/2026.csv', 'not-there.txt'])
                assert.deepEqual(await storage.allFiles('archive'), [])
                await assert.rejects(storage.put('../escape.txt', 'x'), { code: 'E_STORAGE_PATH' })
            }),
        )
        await withApp(async (app) => app.app.scope(async () => assert.equal(storage.disk().name, 'public')), { FILESYSTEM_DISK: 'public' })
    })

    test('the public disk is served at /storage, with cache headers; a missing or hostile path is a 404', async () => {
        await withApp(async (app) => {
            await app.app.scope(() => storage.disk('public').put('avatars/me.png', new Uint8Array([137, 80, 78, 71])))
            const response = await app.get('/storage/avatars/me.png')
            response.assertOk().assertHeader('content-type', 'image/png').assertHeader('cache-control', 'public, max-age=3600')
            response.assertHeader('accept-ranges', 'bytes').assertHeader('x-content-type-options', 'nosniff')
            await app.get('/storage/avatars/missing.png').then((missing) => missing.assertNotFound())
            for (const hostile of [
                '/storage/%2e%2e/private/reports/2026.csv',
                '/storage/..%2fprivate%2fx',
                '/storage/a%00b.png',
                '/storage/%5c..%5cx',
            ]) {
                ;(await app.get(hostile)).assertNotFound()
            }
            assert.equal(
                await app.app.scope(async () => storage.disk('public').url('avatars/me 2.png')),
                'https://shop.test/storage/avatars/me%202.png',
            )
            await app.app.scope(async () =>
                assert.throws(() => storage.url('invoices/1.pdf'), {
                    code: 'E_STORAGE_URL',
                    message: /The local disk has no public URL: its files are private/,
                }),
            )
        })
    })

    test('a response answers a Range request with the part asked for, and an impossible range with 416', async () => {
        await withApp(async (app) => {
            await app.app.scope(() => storage.disk('public').put('media/clip.mp4', 'abcdefghij'))
            const whole = await app.get('/api/media/clip.mp4')
            whole.assertOk().assertHeader('content-length', '10').assertHeader('content-type', 'video/mp4')
            assert.equal(whole.text, 'abcdefghij')
            const part = await app.get('/api/media/clip.mp4', { headers: { range: 'bytes=2-5' } })
            part.assertStatus(206).assertHeader('content-range', 'bytes 2-5/10').assertHeader('content-length', '4')
            assert.equal(part.text, 'cdef')
            const tail = await app.get('/api/media/clip.mp4', { headers: { range: 'bytes=-3' } })
            assert.equal(tail.text, 'hij')
            const open = await app.get('/api/media/clip.mp4', { headers: { range: 'bytes=7-' } })
            assert.equal(open.text, 'hij')
            const several = await app.get('/api/media/clip.mp4', { headers: { range: 'bytes=0-1,4-5' } })
            several.assertOk()
            assert.equal(several.text, 'abcdefghij', 'several ranges get the whole file')
            ;(await app.get('/api/media/clip.mp4', { headers: { range: 'bytes=10-' } }))
                .assertStatus(416)
                .assertHeader('content-range', 'bytes */10')
            ;(await app.get('/api/media/nothing.mp4')).assertNotFound()
        })
    })

    test('a download names the file, and a page or an SVG from a disk is sandboxed', async () => {
        await withApp(async (app) => {
            await app.app.scope(async () => {
                await storage.put('reports/q3.pdf', '%PDF-1.7')
                await storage.disk('public').put('media/page.html', '<script>alert(document.cookie)</script>')
                await storage.disk('public').put('media/logo.svg', '<svg onload="alert(1)"/>')
            })
            const download = await app.get('/api/reports/q3.pdf')
            download
                .assertOk()
                .assertHeader('content-disposition', `attachment; filename="Q3 report.pdf"; filename*=UTF-8''Q3%20report.pdf`)
            for (const name of ['page.html', 'logo.svg']) {
                ;(await app.get(`/api/media/${name}`))
                    .assertHeader('content-security-policy', 'sandbox')
                    .assertHeader('x-content-type-options', 'nosniff')
            }
            assert.equal((await app.get('/api/media/clip.mp4')).headers.get('content-security-policy'), null)
        })
    })

    test('every XML type is sandboxed, and so is a list of types a browser would read as one', async () => {
        await withApp(async (app) => {
            const disk = app.app.scope(() => storage.fake('public'))
            await app.app.scope(async () => {
                await disk.put('media/feed', '<feed xmlns="http://www.w3.org/2005/Atom"/>', { contentType: 'application/atom+xml' })
                await disk.put('media/rss', '<rss/>', { contentType: 'Application/RSS+XML; charset=utf-8' })
                await disk.put('media/listed', '<script>alert(1)</script>', { contentType: 'text/plain, text/html' })
                await disk.put('media/notes', 'plain', { contentType: 'text/plain' })
            })
            for (const name of ['feed', 'rss', 'listed']) {
                ;(await app.get(`/api/media/${name}`)).assertOk().assertHeader('content-security-policy', 'sandbox')
            }
            assert.equal((await app.get('/api/media/notes')).headers.get('content-security-policy'), null)
        })
    })

    test('deleteDirectory() refuses the root, so a folder name that comes out empty cannot empty the disk', async () => {
        await withApp(async (app) =>
            app.app.scope(async () => {
                await storage.put('kept/a.txt', 'kept')
                for (const path of ['', '.', './', './/.']) {
                    await assert.rejects(storage.deleteDirectory(path), { code: 'E_STORAGE_PATH', message: /names the root of the disk/ })
                }
                assert.equal(await storage.text('kept/a.txt'), 'kept')
                await storage.deleteDirectory('./kept/')
                assert.ok(await storage.missing('kept/a.txt'))
            }),
        )
    })

    test('a temporary URL of the private disk works until it expires, and only as signed', async () => {
        await withApp(async (app) => {
            await app.app.scope(() => storage.put('invoices/1.pdf', '%PDF invoice'))
            const { url } = (await app.get('/api/link/1.pdf')).json<{ url: string }>()
            assert.match(url, /^https:\/\/shop\.test\/_storage\/local\/invoices\/1\.pdf\?expires=\d+&signature=/)
            const response = await app.get(pathOf(url))
            response.assertOk().assertHeader('cache-control', 'private, no-store')
            assert.equal(response.text, '%PDF invoice')
            ;(await app.get(pathOf(url).replace('1.pdf', '2.pdf'))).assertForbidden()
            ;(await app.get(pathOf(url).replace(/signature=[^&]+/, 'signature=forged'))).assertForbidden()
            ;(await app.get('/_storage/local/invoices/1.pdf')).assertForbidden()
            const named = await app.app.scope(() => storage.temporaryUrl('invoices/1.pdf', '5 minutes', { download: 'invoice.pdf' }))
            assert.match((await app.get(pathOf(named))).headers.get('content-disposition') ?? '', /^attachment; filename="invoice\.pdf"/)
            app.travel('6 minutes')
            ;(await app.get(pathOf(url))).assertForbidden()
            ;(await app.get('/_storage/s3/x.txt?signature=x')).assertNotFound()
        })
    })

    test('an uploaded file stores itself under a new name with its detected extension, or under a name you choose', async () => {
        await withApp(async (app) => {
            const response = await app.post('/api/avatar', { multipart: { avatar: fakeFile.image('photo.jpeg.exe', 64, 64) } })
            const { path } = response.assertOk().json<{ path: string }>()
            assert.match(path, /^avatars\/[0-9a-f-]{36}\.png$/)
            assert.ok(await app.app.scope(() => storage.disk('public').exists(path)))
            assert.equal(await app.app.scope(() => storage.disk('public').mimeType(path)), 'image/png')
            const named = await app.post('/api/avatar-as', { multipart: { avatar: fakeFile.image('x.png', 8, 8) } })
            named.assertOk().assertJson({ path: 'avatars/me.png' })
            assert.ok(await app.app.scope(() => storage.exists('avatars/me.png')), 'storeAs() without a disk uses the default one')
        })
    })

    test('storage.fake() keeps a disk in memory for the test, with assertions, and its temporary URLs work, even for s3', async () => {
        await withApp(async (app) => {
            const disk = app.app.scope(() => storage.fake('public'))
            const fakeLocal = app.app.scope(() => storage.fake())
            const { path } = (await app.post('/api/avatar', { multipart: { avatar: fakeFile.image('a.png', 8, 8) } })).json<{
                path: string
            }>()
            disk.assertExists(path).assertCount('avatars', 1).assertMissing('avatars/other.png')
            assert.throws(() => disk.assertMissing(path), { message: `Expected no ${path} on the public disk, but it is there.` })
            assert.throws(() => disk.assertExists('avatars/x.png'), {
                message: `Expected avatars/x.png on the public disk, but it is not there. The disk holds: ${path}.`,
            })
            assert.throws(() => disk.assertCount('avatars', 2), {
                message: `Expected 2 files in avatars of the public disk, found 1: ${path}.`,
            })
            await app.app.scope(() => storage.put('invoices/9.pdf', 'faked'))
            fakeLocal.assertExists('invoices/9.pdf', 'faked')
            assert.throws(() => fakeLocal.assertExists('invoices/9.pdf', 'other'), { message: /does not hold the expected contents/ })
            const { url } = (await app.get('/api/link/9.pdf')).json<{ url: string }>()
            assert.equal((await app.get(pathOf(url))).text, 'faked')
            fakeLocal.assertDirectoryEmpty('nowhere')
            const bucket = app.app.scope(() => storage.fake('s3'))
            await app.app.scope(() => storage.disk('s3').put('exports/orders.csv', 'id\n1\n'))
            bucket.assertExists('exports/orders.csv')
            const exported = await app.app.scope(() => storage.disk('s3').temporaryUrl('exports/orders.csv', '5 minutes'))
            assert.match(exported, /^https:\/\/shop\.test\/_storage\/s3\/exports\/orders\.csv\?/)
            assert.equal((await app.get(pathOf(exported))).text, 'id\n1\n')
        })
        assert.equal(await readFile(join(root, 'private', 'invoices', '9.pdf'), 'utf8').catch(() => 'not written'), 'not written')
    })

    test('a driver a provider registers backs a disk, and an unknown disk names the ones there are', async () => {
        await withApp(async (app) =>
            app.app.scope(async () => {
                await storage.disk('scratch').put('a.txt', 'in memory')
                assert.equal(await storage.disk('scratch').text('a.txt'), 'in memory')
                assert.throws(() => storage.disk('backups'), {
                    code: 'E_UNKNOWN_DISK',
                    message: 'There is no disk named "backups". The disks are: local, public, s3, scratch. Add one in config/storage.ts.',
                })
                await assert.rejects(storage.disk('scratch').temporaryUploadUrl('a.txt', '5 minutes'), { code: 'E_STORAGE_TEMPORARY_URL' })
                await assert.rejects(storage.disk('scratch').temporaryUrl('a.txt', '5 minutes'), { code: 'E_STORAGE_TEMPORARY_URL' })
                await assert.rejects(storage.disk('scratch').path('a.txt'), {
                    code: 'E_STORAGE_PATH',
                    message: /keeps no files on this machine/,
                })
            }),
        )
    })

    test('every operation is traced on mimar:storage.operation', async () => {
        const seen: string[] = []
        const channel = diagnostics.tracingChannel<StorageOperationEvent>('mimar:storage.operation')
        const subscriber = {
            start: (event: StorageOperationEvent) => void seen.push(`${event.disk} ${event.operation} ${event.path}`),
            end: () => {},
            asyncStart: () => {},
            asyncEnd: () => {},
            error: () => {},
        }
        channel.subscribe(subscriber)
        try {
            await withApp(async (app) =>
                app.app.scope(async () => {
                    await storage.put('traced/a.txt', 'a')
                    await storage.exists('traced/a.txt')
                    await storage.files('traced')
                }),
            )
        } finally {
            channel.unsubscribe(subscriber)
        }
        assert.deepEqual(seen, ['local put traced/a.txt', 'local exists traced/a.txt', 'local list traced'])
    })

    test('a storage setting that cannot work stops the application with the fix', async () => {
        await assert.rejects(createTestApp(application, { env: { ...env, FILESYSTEM_DISK: 'dropbox' } }), (error: unknown) => {
            assert.ok(error instanceof StartupError)
            assert.match(
                error.message,
                /FILESYSTEM_DISK is "dropbox", which is not a disk\. Use one of: local, public, s3, scratch, or add one in config\/storage\.ts\./,
            )
            return true
        })
        await assert.rejects(
            createTestApp(application, { env: { ...env, FILESYSTEM_DISK: 's3' } }),
            /The s3 disk uses S3 but names no bucket\. Set AWS_BUCKET, or bucket in its settings\./,
        )
        await withApp(async (app) => assert.ok(app), { AWS_BUCKET: '' })
    })
})
