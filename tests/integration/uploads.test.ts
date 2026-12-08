// Uploads: multipart parsing within the route's limits, types detected from the bytes, file rules, temporary files removed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
    existsSync,
    lstatSync,
    lutimesSync,
    mkdirSync,
    readFileSync,
    mkdtempSync,
    readdirSync,
    rmSync,
    statSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { after, describe, test } from 'node:test'
import { generateKey } from 'mimarjs/crypt'
import { type HttpRequest, HttpServer, json, sniff, UploadedFile } from 'mimarjs/http'
import { createTestApp, fakeFile } from 'mimarjs/testing'
import { anyone, input, v, ValidationError, validate } from 'mimarjs/validation'
import { setup } from '../fixtures/app/bootstrap.ts'

// Each test file runs in its own process: its uploads go to a temporary folder of its own, so the folders other
// processes leave in the shared one do not count.
const temporary = mkdtempSync(join(tmpdir(), 'mimar-uploads-test-'))
const previousTemporary = process.env.TMPDIR
process.env.TMPDIR = temporary
after(() => {
    if (previousTemporary === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTemporary
    rmSync(temporary, { recursive: true, force: true })
})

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

const Fields = input({ a: v.string(), b: v.string(), c: v.string(), bio: v.string() }).authorize(anyone)
const Pair = input({ first: v.file(), second: v.file() }).authorize(anyone)

async function where(request: HttpRequest) {
    const form = await request.validate(input({ file: v.file().required() }).authorize(anyone))
    const mode = (path: string) => (statSync(path).mode & 0o777).toString(8)
    return json({
        path: form.file.path,
        file: mode(form.file.path),
        folder: mode(dirname(form.file.path)),
        root: mode(dirname(dirname(form.file.path))),
    })
}

const application = setup
    .withRouting((routing) => {
        routing.api((route) => {
            route.post('/avatar', avatar)
            route.post('/attachment', attachment)
            route.post('/small', (request) => avatar(request)).limits({ uploads: '200b' })
            route.post('/two-files', (request) => avatar(request)).limits({ files: 1 })
            route.post('/slow', slow)
            route.post('/fields', async (request) => json(await request.validate(Fields))).limits({ body: '100b' })
            route.post('/pair', async (request) => json(await request.validate(Pair))).limits({ uploads: '200b' })
            route.post('/where', where)
            route.post('/name', async (request) =>
                json({ name: (await request.validate(input({ file: v.file().required() }).authorize(anyone))).file.name }),
            )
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

    test('limits: the fields of a form, together, stay within the body limit', async () => {
        const instance = await app()
        const headers = { accept: 'application/json' }
        ;(await instance.post('/api/fields', { headers, multipart: { a: 'x'.repeat(40), b: 'x'.repeat(40) } })).assertOk()
        // each field is within the limit, the three are not
        ;(await instance.post('/api/fields', { headers, multipart: { a: 'x'.repeat(40), b: 'x'.repeat(40), c: 'x'.repeat(40) } }))
            .assertStatus(413)
            .assertExactJson({ message: 'The form fields are larger than the 100b limit.' })
        ;(await instance.post('/api/fields', { headers, multipart: { bio: 'x'.repeat(150) } }))
            .assertStatus(413)
            .assertExactJson({ message: 'The form field "bio" is larger than the 100b limit.' })
        await instance.app.close()
    })

    test('limits: the files of a form, together, stay within the upload limit', async () => {
        const instance = await app()
        const headers = { accept: 'application/json' }
        ;(await instance.post('/api/pair', { headers, multipart: { first: fakeFile.create('a.bin', 150) } })).assertOk()
        // each file is within the limit, the two are not
        ;(
            await instance.post('/api/pair', {
                headers,
                multipart: { first: fakeFile.create('a.bin', 150), second: fakeFile.create('b.bin', 150) },
            })
        )
            .assertStatus(413)
            .assertExactJson({ message: 'The uploaded files are larger than the 200b limit.' })
        await instance.app.close()
    })

    test('a multipart body without a boundary, or with a prototype key in a field name, is refused with 400', async () => {
        const instance = await app()
        const send = (type: string, body: string) =>
            instance.app.http.fetch(
                new Request('http://localhost/api/avatar', {
                    method: 'POST',
                    headers: { 'content-type': type, accept: 'application/json' },
                    body,
                }),
            )
        assert.equal((await send('multipart/form-data', 'anything')).status, 400)
        assert.equal((await send('multipart/form-data; boundary=', 'anything')).status, 400)
        const field = (name: string) => `--B\r\nContent-Disposition: form-data; name="${name}"\r\n\r\nx\r\n--B--\r\n`
        for (const name of ['a[__proto__][x]', '__proto__', 'a[b][__proto__]']) {
            const response = await send('multipart/form-data; boundary=B', field(name))
            assert.equal(response.status, 400, name)
            assert.match(((await response.json()) as { message: string }).message, /forbidden key/)
        }
        // containers have no prototype: constructor and prototype are field names like any other
        const kept = await send('multipart/form-data; boundary=B', field('a[constructor][prototype]'))
        assert.notEqual(kept.status, 400)
        assert.equal(({} as Record<string, unknown>).x, undefined)
        await instance.app.close()
    })

    test('a temporary file can be read by this user only', { skip: process.platform === 'win32' }, async () => {
        const instance = await app()
        const response = await instance.post('/api/where', { multipart: { file: fakeFile.image('a.png', 1, 1) } })
        response.assertOk().assertJson({ file: '600', folder: '700', root: '700' })
        assert.equal(dirname(dirname(response.json<{ path: string }>().path)), join(temporary, 'mimar-uploads'))
        await instance.app.close()
    })

    test('an upload folder this user does not own, such as a link put there by another, is not used', {
        skip: process.platform === 'win32',
    }, async () => {
        const instance = await app()
        const own = mkdtempSync(join(temporary, 'shared-'))
        const elsewhere = mkdtempSync(join(temporary, 'elsewhere-'))
        symlinkSync(elsewhere, join(own, 'mimar-uploads'))
        process.env.TMPDIR = own
        try {
            const response = await instance.post('/api/where', { multipart: { file: fakeFile.image('a.png', 1, 1) } })
            response.assertOk().assertJson({ file: '600', folder: '700', root: '700' })
            const path = response.json<{ path: string }>().path
            assert.ok(path.startsWith(join(own, 'mimar-uploads-')), path)
            assert.deepEqual(readdirSync(elsewhere), [])
            // the private folder goes after the response, as the shared one's request folders do
            await wait(20)
            assert.deepEqual(readdirSync(own), ['mimar-uploads'])
        } finally {
            process.env.TMPDIR = temporary
        }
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
        const shared = join(tmpdir(), 'mimar-uploads')
        // the sweep's marker stays; no request folder does
        const leftovers = existsSync(shared) ? readdirSync(shared).filter((name) => name !== '.swept') : []
        assert.deepEqual(leftovers, [])
        await instance.app.close()
    })

    test('a malformed part is refused at once, and the file after it is stopped', async () => {
        const instance = await app()
        // busboy reports the NUL in a part header and goes on parsing; the file it then starts never ends.
        const body = `${[
            '--B',
            'Content-Disposition: form-data; name="name"',
            '',
            'x',
            '--B',
            'Content-Disposition: form-data; name="avatar"; filename="a\u0000.png"',
            'Content-Type: image/png',
            '',
            '',
            '--B',
            'Content-Disposition: form-data; name="other"; filename="b.png"',
            'Content-Type: image/png',
            '',
            'x',
        ].join('\r\n')}\r\n\u0000 and no closing boundary`
        const answer = instance.app.http.fetch(
            new Request('http://localhost/api/avatar', {
                method: 'POST',
                headers: { 'content-type': 'multipart/form-data; boundary=B', accept: 'application/json' },
                body,
            }),
        )
        const response = await Promise.race([answer, wait(2000).then(() => null)])
        assert.ok(response !== null, 'the request was still waiting after 2 seconds')
        assert.equal(response.status, 400)
        await instance.app.close()
    })

    test('the request stops the moment it passes a limit: the answer comes at once and the connection closes', async () => {
        const instance = await app()
        const server = new HttpServer(instance.app.http, { host: '127.0.0.1', port: 0, shutdownTimeoutMs: 1000 })
        const { port } = await server.listen()
        const part =
            '--B\r\nContent-Disposition: form-data; name="avatar"; filename="a.bin"\r\nContent-Type: application/octet-stream\r\n\r\n'
        const head = `POST /api/small HTTP/1.1\r\nHost: x\r\nAccept: application/json\r\nContent-Type: multipart/form-data; boundary=B\r\nTransfer-Encoding: chunked\r\n\r\n${part.length.toString(16)}\r\n${part}\r\n`
        try {
            // a file that never ends, well past the route's 200 byte upload limit
            const outcome = await new Promise<{ reply: string; closed: boolean }>((resolve) => {
                let reply = ''
                let sending: ReturnType<typeof setInterval> | undefined
                const socket = connect(port, '127.0.0.1', () => {
                    socket.write(head)
                    sending = setInterval(() => socket.writable && socket.write(`400\r\n${'x'.repeat(1024)}\r\n`), 1)
                })
                const finish = (closed: boolean) => {
                    clearInterval(sending)
                    clearTimeout(giveUp)
                    socket.destroy()
                    resolve({ reply, closed })
                }
                const giveUp = setTimeout(() => finish(false), 2000)
                socket.on('data', (data) => (reply += data))
                socket.on('error', () => {})
                socket.on('close', () => finish(true))
            })
            assert.match(outcome.reply, /^HTTP\/1\.1 413 /)
            assert.match(outcome.reply, /is larger than the 200b limit\./)
            assert.equal(outcome.closed, true, 'the connection was still open after 2 seconds')
        } finally {
            await server.stop()
            await instance.app.close()
        }
    })

    test('folders a stopped process left behind are swept away, at most once an hour', { skip: process.platform === 'win32' }, async () => {
        const instance = await app()
        const shared = join(temporary, 'mimar-uploads')
        mkdirSync(shared, { recursive: true, mode: 0o700 })
        rmSync(join(shared, '.swept'), { force: true })
        const now = (performance.timeOrigin + performance.now()) / 1000
        const twoHoursAgo = now - 2 * 3600
        /** A folder in the shared one holding a file; `old` makes both two hours old. */
        const folder = (name: string, old: boolean) => {
            const path = join(shared, name)
            mkdirSync(path)
            writeFileSync(join(path, 'file'), 'x')
            if (old) {
                utimesSync(join(path, 'file'), twoHoursAgo, twoHoursAgo)
                utimesSync(path, twoHoursAgo, twoHoursAgo)
            }
            return path
        }
        const left = folder(randomUUID(), true)
        const recent = folder(randomUUID(), false)
        const notOurs = folder('backups', true)
        // a folder whose file is still being written
        const writing = folder(randomUUID(), true)
        utimesSync(join(writing, 'file'), now, now)
        // a link named like a request folder, and as old as `left`: neither it nor what it points to is touched
        const elsewhere = mkdtempSync(join(temporary, 'elsewhere-'))
        writeFileSync(join(elsewhere, 'keep'), 'x')
        utimesSync(join(elsewhere, 'keep'), twoHoursAgo, twoHoursAgo)
        utimesSync(elsewhere, twoHoursAgo, twoHoursAgo)
        const link = join(shared, randomUUID())
        symlinkSync(elsewhere, link)
        lutimesSync(link, twoHoursAgo, twoHoursAgo)
        const upload = async () => (await instance.post('/api/where', { multipart: { file: fakeFile.image('a.png', 1, 1) } })).assertOk()
        const created: string[] = [recent, notOurs, writing, link]
        try {
            await upload()
            assert.equal(existsSync(left), false)
            for (const path of [recent, notOurs, writing]) assert.equal(existsSync(path), true, path)
            assert.ok(lstatSync(link).isSymbolicLink())
            assert.deepEqual(readdirSync(elsewhere), ['keep'])
            // within the hour, what is left behind waits for the next sweep
            const later = folder(randomUUID(), true)
            created.push(later)
            await upload()
            assert.equal(existsSync(later), true)
            // a folder another user owns is left alone (the sweep is told so: only an administrator can make one)
            rmSync(join(shared, '.swept'))
            const getuid = process.getuid!
            process.getuid = () => (/at (async )?sweep \(/.test(new Error().stack ?? '') ? getuid() + 1 : getuid())
            try {
                await upload()
            } finally {
                process.getuid = getuid
            }
            assert.equal(existsSync(later), true)
            // a link where the sweep records its last run is not followed: what it points to stays as it is
            rmSync(join(shared, '.swept'))
            const precious = join(elsewhere, 'precious')
            writeFileSync(precious, 'keep me')
            utimesSync(precious, twoHoursAgo, twoHoursAgo)
            symlinkSync(precious, join(shared, '.swept'))
            lutimesSync(join(shared, '.swept'), twoHoursAgo, twoHoursAgo)
            created.push(join(shared, '.swept'))
            await upload()
            assert.equal(readFileSync(precious, 'utf8'), 'keep me')
            assert.equal(Math.round(statSync(precious).mtimeMs / 1000), Math.round(twoHoursAgo))
            assert.ok(lstatSync(join(shared, '.swept')).isSymbolicLink())
        } finally {
            for (const path of created) rmSync(path, { recursive: true, force: true })
            await instance.app.close()
        }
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

    test("the client's file name loses control and bidirectional characters, and is cut to 255 characters", async () => {
        const file = (name: string) => new UploadedFile({ name, size: 0, clientMimeType: '', path: '/tmp/x', head: new Uint8Array() })
        assert.equal(file('a\u0000b\u0007c\u001fd\u007fe\u0085f\u009f.png').name, 'abcdef.png')
        // marks, embeddings, overrides and isolates that would show `report\u202Efdp.exe` as `reportexe.pdf`
        assert.equal(file('report\u202Efdp.exe\u200E\u200F\u202A\u202B\u202C\u202D\u2066\u2067\u2068\u2069\u061C').name, 'reportfdp.exe')
        assert.equal(file('é😀 ok.txt').name, 'é😀 ok.txt')
        // line and paragraph separators, which end a line in logs and in script; joiners, which some scripts need, stay
        assert.equal(file('a\u2028b\u2029c.txt').name, 'abc.txt')
        assert.equal(file('क\u094D\u200Dष.txt').name, 'क\u094D\u200Dष.txt')
        // characters, not UTF-16 units: an emoji is never cut in half
        assert.equal([...file('😀'.repeat(300)).name].length, 255)
        assert.equal(file('😀'.repeat(300)).name, '😀'.repeat(255))
        // as a browser sends it
        const instance = await app()
        const body = `--B\r\nContent-Disposition: form-data; name="file"; filename*=UTF-8''a%00b%E2%80%AEc.png\r\nContent-Type: image/png\r\n\r\nx\r\n--B--\r\n`
        const response = await instance.app.http.fetch(
            new Request('http://localhost/api/name', {
                method: 'POST',
                headers: { 'content-type': 'multipart/form-data; boundary=B', accept: 'application/json' },
                body,
            }),
        )
        assert.deepEqual(await response.json(), { name: 'abc.png' })
        await instance.app.close()
    })

    test('image() takes raster images; SVG, a document that can run script, only with { svg: true }', async () => {
        const file = (head: Uint8Array) =>
            new UploadedFile({ name: 'x', size: head.length, clientMimeType: 'image/png', path: '/tmp/x', head })
        const svg = file(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))
        const png = file(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        assert.equal(svg.mimeType, 'image/svg+xml')
        assert.equal(svg.isImage(), false)
        assert.equal(svg.isImage({ svg: true }), true)
        assert.equal(png.isImage(), true)
        await assert.rejects(validate({ avatar: v.file().image() }, { avatar: svg }), (error: unknown) => {
            assert.ok(error instanceof ValidationError)
            assert.deepEqual(error.errors, { avatar: ['The avatar field must be an image.'] })
            return true
        })
        assert.equal((await validate({ avatar: v.file().image({ svg: true }) }, { avatar: svg })).avatar, svg)
        assert.equal((await validate({ avatar: v.file().image() }, { avatar: png })).avatar, png)
    })

    test('ISO media files are told apart by their brands', () => {
        /** An `ftyp` box with these brands, and the start of the next box. */
        const ftyp = (major: string, ...compatible: string[]) => {
            const size = 16 + 4 * compatible.length
            const bytes = new Uint8Array(size + 8)
            new DataView(bytes.buffer).setUint32(0, size)
            bytes.set(new TextEncoder().encode(`ftyp${major}\0\0\0\0${compatible.join('')}`), 4)
            return bytes
        }
        const cases: [Uint8Array, string, string][] = [
            [ftyp('isom', 'isom', 'iso2', 'avc1', 'mp41'), 'video/mp4', 'mp4'],
            [ftyp('mp42', 'mp42', 'isom'), 'video/mp4', 'mp4'],
            [ftyp('iso5', 'iso6', 'mp41'), 'video/mp4', 'mp4'],
            [ftyp('dash', 'iso6'), 'video/mp4', 'mp4'],
            [ftyp('M4V ', 'M4V ', 'mp42', 'isom'), 'video/mp4', 'mp4'],
            [ftyp('qt  ', 'qt  '), 'video/quicktime', 'mov'],
            [ftyp('M4A ', 'M4A ', 'mp42', 'isom'), 'audio/mp4', 'm4a'],
            [ftyp('3gp5', '3gp5', 'isom'), 'video/3gpp', '3gp'],
            [ftyp('3g2a', '3g2a'), 'video/3gpp2', '3g2'],
            [ftyp('heic', 'mif1', 'heic'), 'image/heic', 'heic'],
            [ftyp('mif1', 'mif1', 'heic'), 'image/heic', 'heic'],
            [ftyp('mif1', 'mif1', 'miaf'), 'image/heif', 'heif'],
            [ftyp('avif', 'avif', 'mif1', 'miaf'), 'image/avif', 'avif'],
            [ftyp('avis', 'avis', 'msf1'), 'image/avif', 'avif'],
            [ftyp('mif1', 'mif1', 'avif', 'miaf'), 'image/avif', 'avif'],
        ]
        for (const [bytes, type, extension] of cases) {
            assert.deepEqual(sniff(bytes), { type, extension }, new TextDecoder().decode(bytes.subarray(8, 12)))
        }
        // a brand nobody knows is not an MP4, and a box cut short is read without failing
        assert.deepEqual(sniff(ftyp('abcd', 'abcd')), { type: 'application/octet-stream', extension: 'bin' })
        assert.notEqual(sniff(ftyp('isom').subarray(0, 10)).type, 'video/mp4')
        const huge = ftyp('mif1', 'heic')
        new DataView(huge.buffer).setUint32(0, 0xffffffff)
        assert.equal(sniff(huge).type, 'image/heic')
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
