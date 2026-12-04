/// <reference path="./busboy.d.ts" />
// multipart/form-data, parsed with busboy. Files stream to temporary files as they arrive; nothing past a limit is
// buffered, and every temporary file is removed after the response, whatever happened.
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import busboy from 'busboy'
import { HttpError } from '../errors/index.ts'
import { parseSizeBytes } from '../support/index.ts'
import { buildForm } from './form.ts'
import type { HttpRequest } from './request.ts'
import type { Limits } from './types.ts'
import { UploadedFile } from './uploads.ts'

const bytes = (size: Limits['body']) => (typeof size === 'number' ? size : (parseSizeBytes(size) ?? 0))

export async function parseMultipart(request: HttpRequest<unknown>, limits: Readonly<Limits>): Promise<Record<string, unknown>> {
    const directory = join(tmpdir(), 'mimar-uploads', randomUUID())
    // Registered first, so the folder goes away on every path: success, failure, or a client that leaves.
    request.onFinish(() => rm(directory, { recursive: true, force: true }))
    await mkdir(directory, { recursive: true })

    const uploadLimit = bytes(limits.uploads)
    const fieldLimit = bytes(limits.body)
    const headers = Object.fromEntries(request.headers.entries())
    const parser = busboy({
        headers,
        limits: {
            fields: limits.fields,
            files: limits.files,
            fileSize: uploadLimit,
            fieldSize: fieldLimit,
            parts: limits.fields + limits.files,
        },
    })
    const entries: [string, unknown][] = []
    const writes: Promise<void>[] = []
    let total = 0
    let failure: Error | null = null
    const fail = (error: Error) => {
        failure ??= error
    }

    parser.on('field', (name, value, info) => {
        if (info.valueTruncated)
            fail(new HttpError(413, `The form field "${name.slice(0, 50)}" is larger than the ${String(limits.body)} limit.`))
        else entries.push([name, value])
    })
    parser.on('file', (name, stream, info) => {
        if (info.filename === undefined || info.filename === '') {
            stream.resume()
            return
        }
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
            fail(new HttpError(413, `The file "${info.filename.slice(0, 50)}" is larger than the ${String(limits.uploads)} limit.`)),
        )
        writes.push(
            pipeline(stream, counter, createWriteStream(path)).then(
                () => {
                    entries.push([
                        name,
                        new UploadedFile({ name: info.filename, size, clientMimeType: info.mimeType, path, head: Buffer.concat(chunks) }),
                    ])
                },
                (error: Error) => {
                    stream.resume()
                    fail(error)
                },
            ),
        )
    })
    parser.on('filesLimit', () => fail(new HttpError(413, `The form has more than ${limits.files} files.`)))
    parser.on('fieldsLimit', () => fail(new HttpError(413, `The form has more than ${limits.fields} fields.`)))
    parser.on('partsLimit', () => fail(new HttpError(413, 'The form has too many parts.')))

    try {
        await pipeline(Readable.fromWeb(request.stream() as import('node:stream/web').ReadableStream<Uint8Array>), parser)
    } catch (error) {
        fail(error instanceof HttpError ? error : new HttpError(400, 'The multipart body is malformed.'))
    }
    await Promise.all(writes)
    if (failure !== null) throw failure
    return buildForm(entries, { maxFields: limits.fields, maxDepth: limits.jsonDepth })
}
