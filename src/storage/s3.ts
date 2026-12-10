// The s3 driver: Amazon S3 and S3-compatible services (MinIO, Cloudflare R2, DigitalOcean Spaces…) over fetch, signed
// with SigV4. A stream larger than one part is sent as a multipart upload, one part in memory at a time, so a file of
// any size is written in constant memory.
import { createHash } from 'node:crypto'
import { type AwsCredentials, awsEncode, presignAwsUrl, signAwsRequest } from '../aws/index.ts'
import { currentScope } from '../scope/index.ts'
import { type Clock, responseBody } from '../support/index.ts'
import type {
    ByteRange,
    DiskConfig,
    DiskDriver,
    DiskListing,
    DiskRead,
    DiskStat,
    TemporaryUploadUrl,
    TemporaryUrlOptions,
} from './driver.ts'
import { StorageError } from './errors.ts'

export interface S3DiskOptions {
    /** The disk's name, for messages. */
    readonly name: string
    readonly bucket: string
    readonly region: string
    readonly credentials: AwsCredentials
    /** An S3-compatible service's URL; default AWS's own for the region. */
    readonly endpoint?: string | null
    /** Puts the bucket in the path (`https://host/bucket/key`), as most S3-compatible services need. */
    readonly usePathStyleEndpoint?: boolean
    /** Where the files can be read publicly, such as a CDN; default the bucket's own URL. */
    readonly url?: string | null
    /** A folder inside the bucket that the disk keeps its files in. */
    readonly root?: string
    readonly clock: Clock
    /** The size of each part of a multipart upload, and the largest file sent in one request. Default 8 MB. */
    readonly partSize?: number
}

/** The longest a presigned URL can work: 7 days. */
const maxExpires = 604_800

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** An HTTP date (`Wed, 21 Oct 2015 07:28:00 GMT`) as an instant, or null. */
export function parseHttpDate(value: string | null): Temporal.Instant | null {
    const date = value === null ? null : /^[A-Z][a-z]{2}, (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value.trim())
    const month = date === null ? -1 : months.indexOf(date[2]!)
    if (date === null || month === -1) return null
    return Temporal.Instant.from(`${date[3]}-${String(month + 1).padStart(2, '0')}-${date[1]}T${date[4]}:${date[5]}:${date[6]}Z`)
}

function decodeXml(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, name: string) => {
        if (name[0] === '#')
            return String.fromCodePoint(name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)))
        return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()] ?? entity
    })
}

export function escapeXml(text: string): string {
    return text.replace(/[&<>"']/g, (character) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' }[character]};`)
}

/** The text of every `<name>` element in `xml`. */
function texts(xml: string, name: string): string[] {
    return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((match) => decodeXml(match[1]!))
}

function encodeKey(key: string): string {
    return key.split('/').map(awsEncode).join('/')
}

/** Splits a stream into parts of `size` bytes (the last may be shorter). Holds at most one part and one chunk. */
async function* parts(stream: ReadableStream<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
    let pending: Uint8Array[] = []
    let length = 0
    for await (const chunk of stream) {
        let rest = chunk
        while (length + rest.byteLength >= size) {
            const take = size - length
            pending.push(rest.subarray(0, take))
            yield Buffer.concat(pending)
            pending = []
            length = 0
            rest = rest.subarray(take)
        }
        if (rest.byteLength > 0) {
            pending.push(rest)
            length += rest.byteLength
        }
    }
    if (length > 0) yield Buffer.concat(pending)
}

export class S3Disk implements DiskDriver {
    readonly #options: S3DiskOptions
    readonly #endpoint: URL
    readonly #root: string
    readonly #partSize: number

    constructor(options: S3DiskOptions) {
        this.#options = options
        this.#endpoint = new URL(options.endpoint ?? `https://s3.${options.region}.amazonaws.com`)
        this.#root = (options.root ?? '').replace(/^\/+|\/+$/g, '')
        this.#partSize = options.partSize ?? 8 * 1024 * 1024
    }

    /** What is missing from a disk's settings for the s3 driver, or null. */
    static problem(name: string, config: DiskConfig): string | null {
        if (typeof config.bucket !== 'string' || config.bucket === '') {
            return `The ${name} disk uses S3 but names no bucket. Set AWS_BUCKET, or bucket in its settings.`
        }
        if (typeof config.key !== 'string' || config.key === '' || typeof config.secret !== 'string' || config.secret === '') {
            return `The ${name} disk uses S3 but has no credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or key and secret in its settings.`
        }
        return null
    }

    /** Builds the driver from a disk's settings, as `FILESYSTEM_DISK=s3` and the default `s3` disk do. */
    static fromConfig(name: string, config: DiskConfig, clock: Clock): S3Disk {
        const problem = S3Disk.problem(name, config)
        if (problem !== null) throw new StorageError('E_STORAGE_CONFIG', problem)
        const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null)
        return new S3Disk({
            name,
            bucket: config.bucket as string,
            region: text(config.region) ?? 'us-east-1',
            credentials: { accessKeyId: config.key as string, secretAccessKey: config.secret as string, sessionToken: text(config.token) },
            endpoint: text(config.endpoint),
            usePathStyleEndpoint: config.usePathStyleEndpoint === true,
            url: text(config.url),
            root: text(config.root) ?? '',
            clock,
        })
    }

    #key(path: string): string {
        if (this.#root === '') return path
        return path === '' ? this.#root : `${this.#root}/${path}`
    }

    #relative(key: string): string {
        return this.#root === '' ? key : key.slice(this.#root.length + 1)
    }

    #bucketUrl(): string {
        const { protocol, host, pathname } = this.#endpoint
        const base = pathname.replace(/\/+$/, '')
        return this.#options.usePathStyleEndpoint === true
            ? `${protocol}//${host}${base}/${awsEncode(this.#options.bucket)}`
            : `${protocol}//${this.#options.bucket}.${host}${base}`
    }

    #objectUrl(key: string): string {
        return `${this.#bucketUrl()}/${encodeKey(key)}`
    }

    async #send(
        method: string,
        url: string,
        options: { headers?: Record<string, string>; body?: Uint8Array; action: string; path: string; allow?: readonly number[] },
    ): Promise<Response> {
        const signed = signAwsRequest(
            { method, url, headers: options.headers ?? {}, ...(options.body === undefined ? {} : { body: options.body }) },
            {
                region: this.#options.region,
                service: 's3',
                credentials: this.#options.credentials,
                at: this.#options.clock.now(),
                signBody: true,
                normalizePath: false,
            },
        )
        let response: Response
        try {
            response = await fetch(url, {
                method,
                headers: signed.headers,
                ...(options.body === undefined ? {} : { body: options.body }),
                ...(currentScope() === undefined ? {} : { signal: currentScope()!.signal }),
            })
        } catch (error) {
            throw new StorageError(
                'E_STORAGE_S3',
                `The ${this.#options.name} disk could not ${options.action} ${options.path || 'its root'}: S3 could not be reached (${(error as Error).message}).`,
                {
                    cause: error,
                },
            )
        }
        if (response.ok || options.allow?.includes(response.status)) return response
        return this.#fail(response, options.action, options.path)
    }

    async #fail(response: Response, action: string, path: string, body?: string): Promise<never> {
        const text = body ?? (await response.text().catch(() => ''))
        const code = texts(text, 'Code')[0] ?? `${response.status}`
        const message = texts(text, 'Message')[0]
        throw new StorageError(
            'E_STORAGE_S3',
            `The ${this.#options.name} disk could not ${action} ${path || 'its root'}: S3 answered ${response.status} ${code}${message ? `: ${message}` : ''}.`,
        )
    }

    #stat(response: Response): DiskStat {
        const range = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
        return {
            size: range !== null ? Number(range[1]) : Number(response.headers.get('content-length') ?? 0),
            lastModified: parseHttpDate(response.headers.get('last-modified')) ?? this.#options.clock.now(),
            contentType: response.headers.get('content-type'),
        }
    }

    async put(path: string, body: Uint8Array | ReadableStream<Uint8Array>, options: { readonly contentType: string }): Promise<void> {
        const key = this.#key(path)
        if (body instanceof Uint8Array && body.byteLength <= this.#partSize) {
            await this.#putObject(key, path, body, options.contentType)
            return
        }
        const stream = body instanceof Uint8Array ? new Blob([body as Uint8Array<ArrayBuffer>]).stream() : body
        const iterator = parts(stream, this.#partSize)
        const first = await iterator.next()
        const second = first.done ? first : await iterator.next()
        if (first.done || second.done) {
            await this.#putObject(key, path, first.done ? new Uint8Array() : first.value, options.contentType)
            return
        }
        await this.#multipart(key, path, options.contentType, [first.value, second.value], iterator)
    }

    async #putObject(key: string, path: string, body: Uint8Array, contentType: string): Promise<void> {
        const response = await this.#send('PUT', this.#objectUrl(key), {
            headers: { 'content-type': contentType },
            body,
            action: 'write',
            path,
        })
        await response.body?.cancel()
    }

    async #multipart(key: string, path: string, contentType: string, first: Uint8Array[], rest: AsyncGenerator<Uint8Array>): Promise<void> {
        const url = this.#objectUrl(key)
        const created = await this.#send('POST', `${url}?uploads=`, { headers: { 'content-type': contentType }, action: 'write', path })
        const uploadId = texts(await created.text(), 'UploadId')[0]
        if (uploadId === undefined)
            throw new StorageError('E_STORAGE_S3', `The ${this.#options.name} disk could not write ${path}: S3 started no upload.`)
        const upload = `uploadId=${awsEncode(uploadId)}`
        const etags: string[] = []
        try {
            const send = async (part: Uint8Array) => {
                const response = await this.#send('PUT', `${url}?partNumber=${etags.length + 1}&${upload}`, {
                    body: part,
                    action: 'write',
                    path,
                })
                await response.body?.cancel()
                etags.push(response.headers.get('etag') ?? '')
            }
            for (const part of first) await send(part)
            for await (const part of rest) await send(part)
            const manifest = `<CompleteMultipartUpload>${etags
                .map((etag, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>${escapeXml(etag)}</ETag></Part>`)
                .join('')}</CompleteMultipartUpload>`
            const completed = await this.#send('POST', `${url}?${upload}`, {
                headers: { 'content-type': 'application/xml' },
                body: new TextEncoder().encode(manifest),
                action: 'write',
                path,
            })
            // S3 can answer 200 and still fail the upload, with an Error in the body.
            const text = await completed.text()
            if (text.includes('<Error>')) await this.#fail(completed, 'write', path, text)
        } catch (error) {
            await this.#send('DELETE', `${url}?${upload}`, { action: 'abort the upload of', path, allow: [404] })
                .then((response) => response.body?.cancel())
                .catch(() => {})
            throw error
        }
    }

    async read(path: string, range?: ByteRange): Promise<DiskRead | null> {
        const response = await this.#send('GET', this.#objectUrl(this.#key(path)), {
            headers: range === undefined ? {} : { range: `bytes=${range.start}-${range.end}` },
            action: 'read',
            path,
            allow: [404],
        })
        if (response.status === 404) {
            await response.body?.cancel()
            return null
        }
        // Not response.body: fetch cancels the unread body of a Response that is collected, and the caller may read it later.
        return { stat: this.#stat(response), body: responseBody(response) ?? new Blob([]).stream() }
    }

    async stat(path: string): Promise<DiskStat | null> {
        const response = await this.#send('HEAD', this.#objectUrl(this.#key(path)), { action: 'read', path, allow: [404] })
        return response.status === 404 ? null : this.#stat(response)
    }

    async delete(path: string): Promise<void> {
        const response = await this.#send('DELETE', this.#objectUrl(this.#key(path)), { action: 'delete', path, allow: [404] })
        await response.body?.cancel()
    }

    async copy(from: string, to: string): Promise<boolean> {
        const source = `/${this.#options.bucket}/${encodeKey(this.#key(from))}`
        const response = await this.#send('PUT', this.#objectUrl(this.#key(to)), {
            headers: { 'x-amz-copy-source': source },
            action: 'copy',
            path: from,
            allow: [404],
        })
        const text = await response.text()
        if (response.status === 404) return false
        if (text.includes('<Error>')) await this.#fail(response, 'copy', from, text)
        return true
    }

    async move(from: string, to: string): Promise<boolean> {
        if (!(await this.copy(from, to))) return false
        await this.delete(from)
        return true
    }

    /** Every key under a prefix, or the keys and common prefixes directly in it. */
    async #listKeys(prefix: string, delimited: boolean): Promise<{ keys: string[]; prefixes: string[] }> {
        const keys: string[] = []
        const prefixes: string[] = []
        let token: string | null = null
        do {
            const query = [
                'list-type=2',
                `prefix=${awsEncode(prefix)}`,
                ...(delimited ? ['delimiter=%2F'] : []),
                ...(token === null ? [] : [`continuation-token=${awsEncode(token)}`]),
            ].join('&')
            const response = await this.#send('GET', `${this.#bucketUrl()}?${query}`, { action: 'list', path: prefix })
            const xml = await response.text()
            for (const contents of texts(xml, 'Contents')) keys.push(...texts(contents, 'Key'))
            for (const common of texts(xml, 'CommonPrefixes')) prefixes.push(...texts(common, 'Prefix'))
            token = texts(xml, 'IsTruncated')[0] === 'true' ? (texts(xml, 'NextContinuationToken')[0] ?? null) : null
        } while (token !== null)
        return { keys, prefixes }
    }

    #prefix(directory: string): string {
        const key = this.#key(directory)
        return key === '' ? '' : `${key}/`
    }

    async list(directory: string, recursive: boolean): Promise<DiskListing> {
        const { keys, prefixes } = await this.#listKeys(this.#prefix(directory), !recursive)
        const files = keys.filter((key) => !key.endsWith('/')).map((key) => this.#relative(key))
        const directories = new Set(prefixes.map((prefix) => this.#relative(prefix.replace(/\/$/, ''))))
        if (recursive) {
            const base = directory === '' ? 0 : directory.split('/').length
            for (const key of keys) {
                const segments = this.#relative(key.replace(/\/$/, '')).split('/')
                const last = key.endsWith('/') ? segments.length : segments.length - 1
                for (let end = base + 1; end <= last; end++) directories.add(segments.slice(0, end).join('/'))
            }
        }
        directories.delete(directory)
        return { files: files.sort(), directories: [...directories].sort() }
    }

    async makeDirectory(path: string): Promise<void> {
        if (path === '') return
        await this.#putObject(`${this.#key(path)}/`, path, new Uint8Array(), 'application/x-directory')
    }

    async deleteDirectory(path: string): Promise<void> {
        const { keys } = await this.#listKeys(this.#prefix(path), false)
        for (let start = 0; start < keys.length; start += 1000) {
            const batch = keys.slice(start, start + 1000)
            const body = new TextEncoder().encode(
                `<Delete><Quiet>true</Quiet>${batch.map((key) => `<Object><Key>${escapeXml(key)}</Key></Object>`).join('')}</Delete>`,
            )
            const response = await this.#send('POST', `${this.#bucketUrl()}?delete=`, {
                headers: { 'content-type': 'application/xml', 'content-md5': createHash('md5').update(body).digest('base64') },
                body,
                action: 'delete',
                path,
            })
            const text = await response.text()
            if (text.includes('<Error>')) {
                throw new StorageError(
                    'E_STORAGE_S3',
                    `The ${this.#options.name} disk could not delete everything in ${path || 'its root'}: ${texts(text, 'Key')[0] ?? 'a file'} was refused (${texts(text, 'Code')[0] ?? 'an error'}).`,
                )
            }
        }
    }

    url(path: string): string | null {
        const key = this.#key(path)
        const base = this.#options.url
        return base === null || base === undefined ? this.#objectUrl(key) : `${base.replace(/\/+$/, '')}/${encodeKey(key)}`
    }

    #expires(expires: Temporal.Instant): number {
        const seconds = Math.ceil((expires.epochMilliseconds - this.#options.clock.now().epochMilliseconds) / 1000)
        if (seconds < 1 || seconds > maxExpires) {
            throw new StorageError('E_STORAGE_TEMPORARY_URL', `S3 signs URLs that work for 1 second to 7 days, not ${seconds} seconds.`)
        }
        return seconds
    }

    async temporaryUrl(path: string, expires: Temporal.Instant, options: TemporaryUrlOptions): Promise<string> {
        const disposition =
            options.download === undefined
                ? ''
                : `?response-content-disposition=${awsEncode(`attachment; filename="${options.download.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(options.download)}`)}`
        return presignAwsUrl(
            { method: 'GET', url: `${this.#objectUrl(this.#key(path))}${disposition}` },
            {
                region: this.#options.region,
                service: 's3',
                credentials: this.#options.credentials,
                at: this.#options.clock.now(),
                expires: this.#expires(expires),
                normalizePath: false,
            },
        )
    }

    async temporaryUploadUrl(
        path: string,
        expires: Temporal.Instant,
        options: { readonly contentType?: string },
    ): Promise<TemporaryUploadUrl> {
        const headers: Record<string, string> = options.contentType === undefined ? {} : { 'content-type': options.contentType }
        const url = presignAwsUrl(
            { method: 'PUT', url: this.#objectUrl(this.#key(path)), headers },
            {
                region: this.#options.region,
                service: 's3',
                credentials: this.#options.credentials,
                at: this.#options.clock.now(),
                expires: this.#expires(expires),
                normalizePath: false,
            },
        )
        return { url, headers }
    }
}
