// Fuzz tests for what a request brings: form bodies, JSON bodies, the Cookie header, encrypted cookies and multipart
// uploads. Whatever arrives, the parsers answer with a value or a 400 or 413 (never another error), nothing reaches
// Object.prototype, the upload limits hold and every temporary file is removed.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { after, describe, test } from 'node:test'
import { Container } from '../../src/container/index.ts'
import { Encrypter } from '../../src/crypt/index.ts'
import { HttpError } from '../../src/errors/index.ts'
import { decryptCookie, encryptCookie } from '../../src/http/cookies.ts'
import { parseForm } from '../../src/http/form.ts'
import { HttpKernel } from '../../src/http/kernel.ts'
import { HttpRequest, parseJsonBody } from '../../src/http/request.ts'
import { json } from '../../src/http/response.ts'
import { UploadedFile } from '../../src/http/uploads.ts'
import { RouterRecorder } from '../../src/routing/router.ts'
import { RouteTable } from '../../src/routing/table.ts'
import { systemClock } from '../../src/support/index.ts'
import { ascii, forAll, headerSafe, hostile, type Random, runs } from '../fixtures/fuzz.ts'

/** Object.prototype must come out of every parse as it went in. */
function assertPrototypeClean() {
    assert.deepEqual(Object.keys(Object.prototype), [])
    assert.equal(({} as Record<string, unknown>).polluted, undefined)
}

function assertBadInput(error: unknown) {
    assert.ok(error instanceof HttpError, `threw ${String(error)}`)
    assert.ok(error.status === 400 || error.status === 413, `status ${error.status}`)
}

describe('form bodies', () => {
    const names = ['a', 'b', 'tags', '[', ']', '[]', '[0]', '[1]', '[10000]', '[10001]', '[-1]', '[x]', '[__proto__]']
    const pieces = [...names, '__proto__', 'constructor', 'prototype', 'polluted', '=', '&', '%5B', '%5D', '%26', '%3D', '+', '%']

    test('a form body parses within its limits or is refused with 400 or 413', async () => {
        await forAll(
            (random) => random.string([...pieces, ...ascii], 40),
            (body) => {
                try {
                    const form = parseForm(body, { maxFields: 20, maxDepth: 4 })
                    assert.equal(Object.getPrototypeOf(form), null)
                } catch (error) {
                    assertBadInput(error)
                }
                assertPrototypeClean()
            },
        )
    })
})

describe('JSON bodies', () => {
    function value(random: Random, depth: number): unknown {
        const kind = random.int(depth > 6 ? 4 : 7)
        if (kind === 0) return random.string(hostile, 6)
        if (kind === 1) return random.int(1000)
        if (kind === 2) return random.pick([true, false, null])
        if (kind === 3) return random.string(ascii, 3)
        if (kind === 4) return Array.from({ length: random.int(4) }, () => value(random, depth + 1))
        const object: Record<string, unknown> = {}
        for (let index = random.int(4); index > 0; index--) {
            object[random.pick(['a', 'b', '__proto__', 'constructor', 'prototype', 'polluted', random.string(ascii, 4)])] = value(
                random,
                depth + 1,
            )
        }
        return object
    }

    test('a JSON body parses within its depth or is refused with 400', async () => {
        await forAll(
            (random) => {
                if (random.chance(0.2)) return random.string([...ascii, '{', '}', '[', ']', '"', ':', ','], 30)
                if (random.chance(0.1)) return '['.repeat(random.int(5000)) + ']'.repeat(random.int(5000))
                // JSON.stringify drops a `__proto__` key set by assignment, so write such keys into the text.
                return JSON.stringify(value(random, 0)).replaceAll('"polluted"', random.pick(['"__proto__"', '"polluted"']))
            },
            (text) => {
                try {
                    parseJsonBody(text, 8)
                } catch (error) {
                    assertBadInput(error)
                }
                assertPrototypeClean()
            },
        )
    })
})

function request(headers: Record<string, string>): HttpRequest {
    return new HttpRequest({
        method: 'GET',
        url: new URL('http://app.test/'),
        headers: new Headers(headers),
        ip: '127.0.0.1',
        id: 'fuzz',
        signal: new AbortController().signal,
        body: null,
        raw: null,
    })
}

describe('cookies', () => {
    test('any Cookie header reads without throwing, the first of a name wins', async () => {
        await forAll(
            (random) => {
                const pairs = Array.from({ length: random.int(6) }, () =>
                    random.chance(0.8)
                        ? `${random.pick(['a', 'b', '__proto__', random.string(headerSafe, 4)])}=${random.string(headerSafe, 10)}`
                        : random.string(headerSafe, 10),
                )
                return pairs.join(random.pick(['; ', ';', ' ;', ',']))
            },
            (header) => {
                let headers: Headers
                try {
                    headers = new Headers({ cookie: header })
                } catch {
                    return // not a value a client could send
                }
                const incoming = request(Object.fromEntries(headers))
                for (const name of ['a', 'b', '__proto__', 'constructor']) {
                    const value = incoming.cookie(name)
                    assert.ok(value === null || typeof value === 'string')
                    assert.equal(HttpRequest.rawCookie(incoming, name) === null, value === null)
                }
                assertPrototypeClean()
            },
        )
    })

    test('an encrypted cookie that was altered, moved or made up reads as absent', async () => {
        const encrypter = new Encrypter(randomBytes(32)).forPurpose('cookies')
        const sealed = encryptCookie(encrypter, 'session', 'the value')
        await forAll(
            (random) => {
                const kind = random.int(3)
                if (kind === 0) return { name: 'session', payload: random.string([...ascii, sealed], 3) }
                if (kind === 1) return { name: random.pick(['other', 'Session', 'session ']), payload: sealed }
                const bytes = Buffer.from(sealed)
                const at = random.int(bytes.length)
                bytes[at] = (bytes[at]! + 1 + random.int(255)) % 256
                return { name: 'session', payload: bytes.toString('latin1') }
            },
            ({ name, payload }) => {
                const value = decryptCookie(encrypter, name, payload)
                // A payload is read only exactly as it was written: any other spelling, even of the same bytes, is absent.
                if (name === 'session' && payload === sealed) assert.equal(value, 'the value')
                else assert.equal(value, null, `read ${String(value)} from ${payload}`)
            },
        )
    })
})

describe('multipart uploads', () => {
    // Each test file runs in its own process, so the temporary files of this one are counted in a folder of its own.
    const temporary = mkdtempSync(join(tmpdir(), 'mimar-fuzz-uploads-'))
    const previous = process.env.TMPDIR
    process.env.TMPDIR = temporary
    after(() => {
        if (previous === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = previous
        rmSync(temporary, { recursive: true, force: true })
    })

    const limits = { body: 256, uploads: 1024, fields: 5, files: 2 }
    const reported: unknown[] = []
    const container = new Container()
    const recorder = new RouterRecorder('api', '')
    recorder
        .post('/upload', async (incoming: HttpRequest) => {
            const { data } = await HttpRequest.parsedBody(incoming)
            const entries = Object.values(data as Record<string, unknown>).flat()
            const files = entries.filter((entry) => entry instanceof UploadedFile)
            return json({
                fields: entries.length - files.length,
                files: files.length,
                bytes: files.reduce((sum, file) => sum + file.size, 0),
            })
        })
        .limits(limits)
    const kernel = new HttpKernel({
        app: {
            clock: systemClock,
            environment: 'testing',
            timeZone: 'UTC',
            resolve: container.resolve.bind(container),
            report: (error: unknown) => void reported.push(error),
        },
        matcher: new RouteTable(recorder.definitions, recorder.fallbackDefinition),
        middleware: { global: [], web: [], api: [] },
        errors: { render: async () => null, report: (error) => void reported.push(error), debug: false },
        trustedProxies: [],
        appUrl: 'http://localhost:8000',
    })

    function body(random: Random): { boundary: string; text: string } {
        const boundary = `fuzz${random.int(1e9)}`
        let text = random.chance(0.1) ? random.string(ascii, 20) : ''
        for (let part = random.int(9); part > 0; part--) {
            const name = random.chance(0.8) ? random.pick(['a', 'b[]', 'c[x]', 'file', 'files[]']) : random.string(hostile, 6)
            const isFile = random.chance(0.5)
            const filename = random.chance(0.7) ? random.pick(['a.txt', '../../etc/passwd', 'x.png', '']) : random.string(hostile, 8)
            const size = random.pick([0, 1, 100, 300, 600, 1100])
            text += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${isFile ? `; filename="${filename}"` : ''}\r\n`
            if (isFile) text += `Content-Type: ${random.pick(['text/plain', 'image/png', 'text/html', random.string(ascii, 8)])}\r\n`
            text += `\r\n${'x'.repeat(size)}\r\n`
            if (random.chance(0.05)) text += random.string(hostile, 10)
        }
        if (random.chance(0.9)) text += `--${boundary}--\r\n`
        return { boundary, text }
    }

    test('an upload is taken within its limits or refused with 400 or 413, and leaves no temporary file', async () => {
        await forAll(
            body,
            async ({ boundary, text }) => {
                const response = await kernel.fetch(
                    new Request('http://app.test/upload', {
                        method: 'POST',
                        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
                        body: text,
                    }),
                )
                const status = response.status
                const answer = await response.text()
                assert.ok([200, 400, 413].includes(status), `status ${status}: ${answer}`)
                if (status === 200) {
                    const taken = JSON.parse(answer) as { fields: number; files: number; bytes: number }
                    assert.ok(taken.fields <= limits.fields && taken.files <= limits.files && taken.bytes <= limits.uploads, answer)
                }
                assert.deepEqual(reported, [])
            },
            // Each input is a request through the kernel, with files written and removed: half the runs of the others.
            { runs: Math.ceil(runs / 2) },
        )
        // Temporary files go when the response finishes; give the last removals a moment.
        await wait(50)
        const uploads = join(temporary, 'mimar-uploads')
        // the sweep's marker stays; no request folder does
        assert.deepEqual(existsSync(uploads) ? readdirSync(uploads).filter((name) => name !== '.swept') : [], [])
    })
})
