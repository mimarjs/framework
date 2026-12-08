/// <reference path="./busboy.d.ts" />
// multipart/form-data, parsed with busboy. Files stream to temporary files as they arrive; at the first limit passed or
// malformed part, reading stops and the request is answered, and every temporary file is removed after the response,
// whatever happened.
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import busboy from 'busboy'
import { HttpError } from '../errors/index.ts'
import { parseSizeBytes } from '../support/index.ts'
import { buildForm } from './form.ts'
import type { BodySource, HttpRequest } from './request.ts'
import type { Limits } from './types.ts'
import { clientFileName, UploadedFile } from './uploads.ts'

const bytes = (size: Limits['body']) => (typeof size === 'number' ? size : (parseSizeBytes(size) ?? 0))

/**
 * Makes the request's folder for its uploads, removed after the response whatever happens: in `<tmpdir>/mimar-uploads`,
 * open to this user only. Every local user can write to the temporary folder, so another may have made that folder
 * first, or put a link there; then the request gets a private folder of its own beside it, so nobody else can read an
 * upload or swap it for another file.
 */
async function uploadsFolder(request: HttpRequest<unknown>): Promise<string> {
    const shared = join(tmpdir(), 'mimar-uploads')
    let usable = false
    try {
        await mkdir(shared, { recursive: true, mode: 0o700 })
        const stats = await lstat(shared)
        usable = stats.isDirectory() && (process.getuid === undefined || stats.uid === process.getuid())
        // A folder made by an earlier version with the default mode.
        if (usable && (stats.mode & 0o077) !== 0) await chmod(shared, 0o700)
    } catch {
        // the name is taken by a file
    }
    if (!usable) {
        const directory = await mkdtemp(join(tmpdir(), 'mimar-uploads-'))
        request.onFinish(() => rm(directory, { recursive: true, force: true }))
        return directory
    }
    const directory = join(shared, randomUUID())
    // Registered first, so the folder goes away on every path: success, failure, or a client that leaves.
    request.onFinish(() => rm(directory, { recursive: true, force: true }))
    await mkdir(directory, { mode: 0o700 })
    return directory
}

function malformed(): HttpError {
    return new HttpError(400, 'The multipart body is malformed.')
}

export async function parseMultipart(
    request: HttpRequest<unknown>,
    limits: Readonly<Limits>,
    body: BodySource,
): Promise<Record<string, unknown>> {
    const uploadLimit = bytes(limits.uploads)
    const fieldLimit = bytes(limits.body)
    const headers = Object.fromEntries(request.headers.entries())
    let parser: ReturnType<typeof busboy>
    try {
        parser = busboy({
            headers,
            limits: {
                fields: limits.fields,
                files: limits.files,
                fileSize: uploadLimit,
                fieldSize: fieldLimit,
                parts: limits.fields + limits.files,
            },
        })
    } catch {
        // A Content-Type without a boundary: the client's mistake, not the server's.
        throw malformed()
    }

    const directory = await uploadsFolder(request)
    const entries: [string, unknown][] = []
    const writes: Promise<void>[] = []
    // The files being written. busboy goes on parsing after it reports a malformed part, and a file it then starts may
    // never end; when the form fails, these are stopped, so no write waits forever with its file open.
    const writing = new Set<Readable>()
    let total = 0
    // The fields are held in memory, so all of them together, names included, stay within the body limit, as an
    // urlencoded form does; only file content goes to disk and counts against the upload limit.
    let fieldBytes = 0
    let failure: Error | null = null
    // The first failure stops everything at once: the body is no longer read, the files no longer written. The request
    // is answered without waiting for the client to finish sending, and the answer closes the connection.
    const stop = new AbortController()
    const signal = AbortSignal.any([request.signal, stop.signal])
    const fail = (error: Error) => {
        if (failure !== null) return
        failure = error
        stop.abort(error)
    }

    parser.on('field', (name, value, info) => {
        if (failure !== null) return
        fieldBytes += Buffer.byteLength(name) + Buffer.byteLength(value)
        if (info.valueTruncated)
            fail(new HttpError(413, `The form field "${name.slice(0, 50)}" is larger than the ${String(limits.body)} limit.`))
        else if (fieldBytes > fieldLimit) fail(new HttpError(413, `The form fields are larger than the ${String(limits.body)} limit.`))
        else entries.push([name, value])
    })
    parser.on('file', (name, stream, info) => {
        if (failure !== null || info.filename === undefined || info.filename === '') {
            // Read and dropped. busboy may still report the form's end on this stream, which nothing else listens to.
            stream.on('error', () => {})
            stream.resume()
            return
        }
        writing.add(stream)
        const path = join(directory, randomUUID())
        const chunks: Uint8Array[] = []
        let headSize = 0
        let size = 0
        const counter = new Transform({
            transform(chunk: Buffer, _encoding, done) {
                size += chunk.length
                total += chunk.length
                if (total > uploadLimit)
                    return done(new HttpError(413, `The uploaded files are larger than the ${String(limits.uploads)} limit.`))
                if (headSize < 4096) {
                    chunks.push(chunk.subarray(0, 4096 - headSize))
                    headSize += Math.min(chunk.length, 4096 - headSize)
                }
                done(null, chunk)
            },
        })
        stream.on('limit', () =>
            fail(
                new HttpError(
                    413,
                    `The file "${clientFileName(info.filename).slice(0, 50)}" is larger than the ${String(limits.uploads)} limit.`,
                ),
            ),
        )
        // busboy finishes the form only once every file stream has ended, and a destroyed stream never ends: the file
        // stream is piped, not put in the pipeline, so a failed write (a limit passed, a full disk) leaves it to be read
        // to its end and dropped, and the rest of the form is parsed.
        const written = pipeline(counter, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal })
        stream.on('error', (error) => counter.destroy(error))
        stream.pipe(counter)
        writes.push(
            written
                .then(
                    () => {
                        entries.push([
                            name,
                            new UploadedFile({
                                name: info.filename,
                                size,
                                clientMimeType: info.mimeType,
                                path,
                                head: Buffer.concat(chunks),
                            }),
                        ])
                    },
                    (error: Error) => {
                        stream.unpipe(counter)
                        stream.resume()
                        fail(error)
                    },
                )
                .finally(() => writing.delete(stream)),
        )
    })
    parser.on('filesLimit', () => fail(new HttpError(413, `The form has more than ${limits.files} files.`)))
    parser.on('fieldsLimit', () => fail(new HttpError(413, `The form has more than ${limits.fields} fields.`)))
    parser.on('partsLimit', () => fail(new HttpError(413, 'The form has too many parts.')))

    try {
        const source = ReadableStream.from(body ?? []) as import('node:stream/web').ReadableStream<Uint8Array>
        await pipeline(Readable.fromWeb(source), parser, { signal })
    } catch (error) {
        // The route's timeout aborts the request with its own answer.
        const reason: unknown = request.signal.aborted ? request.signal.reason : error
        fail(reason instanceof HttpError ? reason : malformed())
    }
    if (failure !== null) for (const stream of writing) stream.destroy(failure)
    await Promise.all(writes)
    if (failure !== null) throw failure
    return buildForm(entries, { maxFields: limits.fields, maxDepth: limits.jsonDepth })
}
