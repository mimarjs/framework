// Uploads: multipart parsing within the route's limits, types detected from the bytes, file rules, temporary files removed.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { generateKey } from 'mimarjs/crypt'
import { type HttpRequest, json, sniff, UploadedFile } from 'mimarjs/http'
import { createTestApp, fakeFile } from 'mimarjs/testing'
import { anyone, input, v } from 'mimarjs/validation'
import { setup } from '../fixtures/app/bootstrap.ts'

const seen: string[] = []

const Avatar = input({
    name: v.string().required(),
    avatar: v.file().required().image().maxSize('1kb').dimensions({ maxWidth: 1000 }),
    tags: v.array(v.string()),
}).authorize(anyone)

const Attachment = input({ attachment: v.file().required().mimes('application/pdf', 'text/plain').extensions('pdf', 'txt') }).authorize(
    anyone,
)

async function avatar(request: HttpRequest) {
    const form = await request.validate(Avatar)
    seen.push(form.avatar.path)
    return json({
        name: form.name,
        tags: form.tags,
        file: form.avatar,
        dimensions: form.avatar.dimensions(),
        exists: existsSync(form.avatar.path),
    })
}

async function attachment(request: HttpRequest) {
    const form = await request.validate(Attachment)
    return json({ type: form.attachment.mimeType, claimed: form.attachment.clientMimeType, extension: form.attachment.extension })
}

async function slow(request: HttpRequest) {
    const form = await request.validate(input({ file: v.file().required() }).authorize(anyone))
    seen.push(form.file.path)
    await wait(200)
    return json({})
}

const application = setup
    .withRouting((routing) => {
        routing.api((route) => {
            route.post('/avatar', avatar)
            route.post('/attachment', attachment)
            route.post('/small', (request) => avatar(request)).limits({ uploads: '200b' })
            route.post('/two-files', (request) => avatar(request)).limits({ files: 1 })
            route.post('/slow', slow)
        })
    })
    .create()

const app = () => createTestApp(application, { env: { APP_KEY: generateKey(), LOG_CHANNEL: 'null' } })

describe('uploads', () => {
    test('fields and files arrive together, with the type detected from the bytes', async () => {
        const instance = await app()
        const response = await instance.post('/api/avatar', {
            headers: { accept: 'application/json' },
            multipart: { name: 'Ada', tags: ['a', 'b'], avatar: fakeFile.image('me.png', 640, 480) },
        })
        response.assertOk().assertJson({
            name: 'Ada',
            tags: ['a', 'b'],
            file: { name: 'me.png', mimeType: 'image/png' },
            dimensions: { width: 640, height: 480 },
            exists: true,
        })
        await instance.app.close()
    })

    test('the temporary file is gone after the response', async () => {
        const instance = await app()
        seen.length = 0
        ;(
            await instance.post('/api/avatar', {
                headers: { accept: 'application/json' },
                multipart: { name: 'Ada', avatar: fakeFile.image('me.png', 10, 10) },
            })
        ).assertOk()
        await wait(10)
        assert.equal(seen.length, 1)
        assert.equal(existsSync(seen[0]!), false)
        await instance.app.close()
    })

    test('the type the client claims is not trusted', async () => {
        const instance = await app()
        const disguised = await instance.post('/api/avatar', {
            headers: { accept: 'application/json' },
            multipart: { name: 'Ada', avatar: fakeFile.text('evil.png', 'not an image', 'image/png') },
        })
        disguised.assertUnprocessable().assertJsonPath('errors.avatar.0', 'The avatar field must be an image.')
        const pdf = await instance.post('/api/attachment', {
            headers: { accept: 'application/json' },
            multipart: { attachment: new File(['%PDF-1.7 rest of file'], 'report.txt', { type: 'text/plain' }) },
        })
        pdf.assertOk().assertExactJson({ type: 'application/pdf', claimed: 'text/plain', extension: 'pdf' })
        await instance.app.close()
    })

    test('file rules: size and dimensions', async () => {
        const instance = await app()
        const big = await instance.post('/api/avatar', {
            headers: { accept: 'application/json' },
            multipart: { name: 'x', avatar: fakeFile.image('big.png', 2000, 10) },
        })
        big.assertUnprocessable().assertJson({ errors: { avatar: ['The avatar field has invalid image dimensions.'] } })
        const heavy = await instance.post('/api/attachment', {
            headers: { accept: 'application/json' },
            multipart: { attachment: fakeFile.create('huge.bin', 2048) },
        })
        heavy.assertUnprocessable()
        await instance.app.close()
    })

    test('limits: the upload size and the number of files, answered with 413', async () => {
        const instance = await app()
        const tooBig = await instance.post('/api/small', {
            headers: { accept: 'application/json' },
            multipart: { name: 'x', avatar: fakeFile.create('a.bin', 5000) },
        })
        tooBig.assertStatus(413)
        const tooMany = await instance.post('/api/two-files', {
            headers: { accept: 'application/json' },
            multipart: { name: 'x', avatar: fakeFile.image('a.png', 1, 1), other: fakeFile.image('b.png', 1, 1) },
        })
        tooMany.assertStatus(413)
        await instance.app.close()
    })

    test('no temporary file survives a failed request', async () => {
        const instance = await app()
        seen.length = 0
        // a validation failure after the file was written
        await instance.post('/api/avatar', {
            headers: { accept: 'application/json' },
            multipart: { avatar: fakeFile.image('a.png', 5, 5) },
        })
        await wait(20)
        const { readdirSync } = await import('node:fs')
        const { join } = await import('node:path')
        const { tmpdir } = await import('node:os')
        const leftovers = existsSync(join(tmpdir(), 'mimar-uploads')) ? readdirSync(join(tmpdir(), 'mimar-uploads')) : []
        assert.deepEqual(leftovers, [])
        await instance.app.close()
    })

    test('no temporary file survives a client that leaves', async () => {
        const instance = await app()
        seen.length = 0
        const controller = new AbortController()
        const form = new FormData()
        form.append('file', fakeFile.image('a.png', 5, 5))
        const pending = instance.app.http.fetch(
            new Request('http://localhost/api/slow', { method: 'POST', body: form, signal: controller.signal }),
        )
        await wait(50)
        controller.abort()
        await pending.catch(() => {})
        await wait(300)
        assert.equal(seen.length, 1)
        assert.equal(existsSync(seen[0]!), false)
        await instance.app.close()
    })
})

describe('type detection', () => {
    test('known signatures and the fallbacks', () => {
        assert.equal(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])).type, 'image/jpeg')
        assert.equal(sniff(new TextEncoder().encode('%PDF-1.4')).type, 'application/pdf')
        assert.equal(sniff(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).type, 'image/svg+xml')
        assert.equal(sniff(new TextEncoder().encode('plain words')).type, 'text/plain')
        assert.equal(sniff(new Uint8Array([0, 1, 2, 3])).type, 'application/octet-stream')
    })

    test('an UploadedFile serializes without its path', () => {
        const file = new UploadedFile({
            name: 'a.png',
            size: 3,
            clientMimeType: 'image/png',
            path: '/tmp/secret-path',
            head: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        })
        assert.equal(JSON.stringify(file), '{"name":"a.png","size":3,"mimeType":"image/png"}')
    })
})
