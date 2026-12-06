// A fake S3 for the s3 driver's tests: path-style buckets, objects, ranges, copies, listings with pagination, multipart
// uploads, batch deletes and presigned URLs. It checks every signature (headers or query) and every body hash, so a
// request the driver signs wrongly fails here as it would on AWS.
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { presignAwsUrl, signAwsRequest } from '../../src/aws/index.ts'

export const s3Credentials = { accessKeyId: 'AKIDFAKES3', secretAccessKey: 'fake-s3-secret' }
export const s3Region = 'us-east-1'

interface StoredObject {
    bytes: Uint8Array | null
    size: number
    sha256: string
    contentType: string
    lastModified: Temporal.Instant
}

export interface FakeS3Options {
    /** Keeps only the size and hash of objects, for multi-gigabyte uploads. */
    discardBodies?: boolean
    /** Keys per page of a listing. Default 1000. */
    maxKeys?: number
    /** The smallest part but the last of a multipart upload, as S3's 5 MB. Default 0. */
    minPartSize?: number
}

export interface RecordedS3Request {
    method: string
    path: string
    query: URLSearchParams
}

function xml(response: ServerResponse, status: number, body: string): void {
    response.writeHead(status, { 'content-type': 'application/xml' }).end(`<?xml version="1.0" encoding="UTF-8"?>${body}`)
}

function escapeXml(text: string): string {
    return text.replace(/[&<>"']/g, (character) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' }[character]};`)
}

function error(response: ServerResponse, status: number, code: string, message: string): void {
    xml(response, status, `<Error><Code>${code}</Code><Message>${escapeXml(message)}</Message></Error>`)
}

function httpDate(instant: Temporal.Instant): string {
    const time = instant.toZonedDateTimeISO('UTC')
    const two = (value: number) => String(value).padStart(2, '0')
    const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][time.dayOfWeek - 1]
    const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][time.month - 1]
    return `${day}, ${two(time.day)} ${month} ${time.year} ${two(time.hour)}:${two(time.minute)}:${two(time.second)} GMT`
}

function instantOf(stamp: string): Temporal.Instant {
    return Temporal.Instant.from(
        `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`,
    )
}

export class FakeS3 {
    readonly objects = new Map<string, StoredObject>()
    readonly requests: RecordedS3Request[] = []
    /** The fake's clock, which presigned URLs expire by. */
    now: () => Temporal.Instant = () => Temporal.Now.instant()
    readonly #server: Server
    readonly #options: FakeS3Options
    readonly #uploads = new Map<string, { key: string; contentType: string; parts: Map<number, StoredObject & { etag: string }> }>()
    #failures: { status: number; code: string; message: string; when: (request: RecordedS3Request) => boolean }[] = []

    private constructor(server: Server, options: FakeS3Options) {
        this.#server = server
        this.#options = options
    }

    static async start(options: FakeS3Options = {}): Promise<FakeS3> {
        let fake: FakeS3 | null = null
        const server = createServer((request, response) => {
            void fake!.#handle(request, response).catch((failure: unknown) => {
                if (!response.headersSent) error(response, 500, 'InternalError', (failure as Error).message)
                else response.destroy()
            })
        })
        fake = new FakeS3(server, options)
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        return fake
    }

    get endpoint(): string {
        return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
    }

    /** Answers the next request (that `when` accepts) with an S3 error. */
    failNext(status: number, code: string, message: string, when: (request: RecordedS3Request) => boolean = () => true): void {
        this.#failures.push({ status, code, message, when })
    }

    close(): Promise<void> {
        this.#server.closeAllConnections()
        return new Promise((resolve) => this.#server.close(() => resolve()))
    }

    #store(bytes: Uint8Array, contentType: string): StoredObject {
        return {
            bytes: this.#options.discardBodies === true ? null : bytes,
            size: bytes.byteLength,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            contentType,
            lastModified: this.now(),
        }
    }

    /** Checks the signature in the headers or the query; null when it holds, else why not. */
    #verify(request: IncomingMessage, raw: string, body: Uint8Array): string | null {
        const url = `${this.endpoint}${raw}`
        const query = new URL(url).searchParams
        if (query.has('X-Amz-Signature')) {
            const [accessKeyId] = (query.get('X-Amz-Credential') ?? '').split('/')
            if (accessKeyId !== s3Credentials.accessKeyId) return 'unknown access key'
            const at = instantOf(query.get('X-Amz-Date') ?? '')
            const expires = Number(query.get('X-Amz-Expires'))
            if (at.add({ seconds: expires }).epochMilliseconds < this.now().epochMilliseconds) return 'Request has expired'
            const kept = raw
                .slice(raw.indexOf('?') + 1)
                .split('&')
                .filter((pair) => !pair.startsWith('X-Amz-'))
            const base = `${this.endpoint}${raw.slice(0, raw.indexOf('?'))}${kept.length > 0 ? `?${kept.join('&')}` : ''}`
            const headers: Record<string, string> = {}
            for (const name of (query.get('X-Amz-SignedHeaders') ?? '').split(';')) {
                if (name !== 'host') headers[name] = String(request.headers[name] ?? '')
            }
            const expected = presignAwsUrl(
                { method: request.method!, url: base, headers },
                { region: s3Region, service: 's3', credentials: s3Credentials, at, expires, normalizePath: false },
            )
            return new URL(expected).searchParams.get('X-Amz-Signature') === query.get('X-Amz-Signature') ? null : 'SignatureDoesNotMatch'
        }
        const authorization = request.headers.authorization ?? ''
        const match = /Credential=([^/]+)\/[^,]+, SignedHeaders=([^,]+), Signature=([0-9a-f]+)/.exec(authorization)
        if (match === null) return 'no signature'
        if (match[1] !== s3Credentials.accessKeyId) return 'unknown access key'
        const hash = request.headers['x-amz-content-sha256']
        if (hash !== createHash('sha256').update(body).digest('hex')) return 'the body does not match x-amz-content-sha256'
        const headers: Record<string, string> = {}
        for (const name of match[2]!.split(';')) {
            if (!['host', 'x-amz-date', 'x-amz-content-sha256', 'x-amz-security-token'].includes(name))
                headers[name] = String(request.headers[name] ?? '')
        }
        const signed = signAwsRequest(
            { method: request.method!, url, headers, body },
            {
                region: s3Region,
                service: 's3',
                credentials: s3Credentials,
                at: instantOf(String(request.headers['x-amz-date'])),
                signBody: true,
                normalizePath: false,
            },
        )
        return signed.signature === match[3] ? null : 'SignatureDoesNotMatch'
    }

    async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const raw = request.url ?? '/'
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(chunk as Buffer)
        const body = new Uint8Array(Buffer.concat(chunks))
        const url = new URL(raw, this.endpoint)
        const query = url.searchParams
        const recorded = { method: request.method!, path: url.pathname, query }
        this.requests.push(recorded)
        const failing = this.#failures.findIndex((failure) => failure.when(recorded))
        if (failing !== -1) {
            const [failure] = this.#failures.splice(failing, 1)
            return error(response, failure!.status, failure!.code, failure!.message)
        }
        const problem = this.#verify(request, raw, body)
        if (problem !== null)
            return error(response, 403, problem === 'Request has expired' ? 'AccessDenied' : 'SignatureDoesNotMatch', problem)

        const [, bucket = '', ...rest] = url.pathname.split('/')
        const key = rest.map((segment) => decodeURIComponent(segment)).join('/')
        const id = `${bucket}/${key}`
        const method = request.method!
        if (key === '' && method === 'PUT') return void response.writeHead(200).end()
        if (key === '' && method === 'GET') return this.#list(response, bucket, query)
        if (key === '' && method === 'POST' && query.has('delete')) {
            if (request.headers['content-md5'] !== createHash('md5').update(body).digest('base64')) {
                return error(response, 400, 'InvalidDigest', 'Content-MD5 does not match')
            }
            const text = new TextDecoder().decode(body)
            for (const [, name] of text.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) {
                this.objects.delete(
                    `${bucket}/${name!.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity]!)}`,
                )
            }
            return xml(response, 200, '<DeleteResult/>')
        }
        if (method === 'POST' && query.has('uploads')) {
            const uploadId = crypto.randomUUID()
            this.#uploads.set(uploadId, {
                key: id,
                contentType: String(request.headers['content-type'] ?? 'binary/octet-stream'),
                parts: new Map(),
            })
            return xml(response, 200, `<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`)
        }
        if (query.has('uploadId')) return this.#multipart(request, response, query.get('uploadId')!, query, body)
        if (method === 'PUT') {
            const source = request.headers['x-amz-copy-source']
            if (typeof source === 'string') {
                const from = this.objects.get(decodeURIComponent(source).replace(/^\//, ''))
                if (from === undefined) return error(response, 404, 'NoSuchKey', 'The specified key does not exist.')
                this.objects.set(id, { ...from, lastModified: this.now() })
                return xml(response, 200, '<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>')
            }
            this.objects.set(id, this.#store(body, String(request.headers['content-type'] ?? 'binary/octet-stream')))
            return void response.writeHead(200, { etag: `"${createHash('md5').update(body).digest('hex')}"` }).end()
        }
        if (method === 'DELETE') {
            this.objects.delete(id)
            return void response.writeHead(204).end()
        }
        const object = this.objects.get(id)
        if (object === undefined)
            return method === 'HEAD'
                ? void response.writeHead(404).end()
                : error(response, 404, 'NoSuchKey', 'The specified key does not exist.')
        const headers: Record<string, string> = {
            'content-type': object.contentType,
            'last-modified': httpDate(object.lastModified),
            etag: `"${object.sha256.slice(0, 32)}"`,
        }
        const range = /^bytes=(\d+)-(\d+)$/.exec(String(request.headers.range ?? ''))
        const bytes = object.bytes ?? new Uint8Array(object.size)
        if (range !== null) {
            const [start, end] = [Number(range[1]), Math.min(Number(range[2]), object.size - 1)]
            headers['content-range'] = `bytes ${start}-${end}/${object.size}`
            headers['content-length'] = String(end - start + 1)
            response.writeHead(206, headers)
            return void response.end(method === 'HEAD' ? undefined : bytes.subarray(start, end + 1))
        }
        headers['content-length'] = String(object.size)
        response.writeHead(200, headers)
        response.end(method === 'HEAD' ? undefined : bytes)
    }

    #list(response: ServerResponse, bucket: string, query: URLSearchParams): void {
        const prefix = query.get('prefix') ?? ''
        const delimiter = query.get('delimiter')
        const start = query.get('continuation-token') ?? ''
        const keys = [...this.objects.keys()]
            .filter((id) => id.startsWith(`${bucket}/`))
            .map((id) => id.slice(bucket.length + 1))
            .filter((key) => key.startsWith(prefix))
            .sort()
        const entries: { key?: string; prefix?: string }[] = []
        const seen = new Set<string>()
        for (const key of keys) {
            const rest = key.slice(prefix.length)
            const at = delimiter === null ? -1 : rest.indexOf(delimiter)
            if (at === -1) entries.push({ key })
            else {
                const common = prefix + rest.slice(0, at + 1)
                if (!seen.has(common)) entries.push({ prefix: common })
                seen.add(common)
            }
        }
        const sorted = entries
            .sort((a, b) => ((a.key ?? a.prefix)! < (b.key ?? b.prefix)! ? -1 : 1))
            .filter((entry) => (entry.key ?? entry.prefix)! > start)
        const page = sorted.slice(0, this.#options.maxKeys ?? 1000)
        const truncated = page.length < sorted.length
        const last = page.at(-1)
        xml(
            response,
            200,
            `<ListBucketResult><Name>${bucket}</Name><Prefix>${escapeXml(prefix)}</Prefix><IsTruncated>${truncated}</IsTruncated>${
                truncated ? `<NextContinuationToken>${escapeXml((last!.key ?? last!.prefix)!)}</NextContinuationToken>` : ''
            }${page
                .map((entry) =>
                    entry.key !== undefined
                        ? `<Contents><Key>${escapeXml(entry.key)}</Key><Size>${this.objects.get(`${bucket}/${entry.key}`)!.size}</Size></Contents>`
                        : `<CommonPrefixes><Prefix>${escapeXml(entry.prefix!)}</Prefix></CommonPrefixes>`,
                )
                .join('')}</ListBucketResult>`,
        )
    }

    #multipart(request: IncomingMessage, response: ServerResponse, uploadId: string, query: URLSearchParams, body: Uint8Array): void {
        const upload = this.#uploads.get(uploadId)
        if (upload === undefined) {
            error(response, 404, 'NoSuchUpload', 'The specified upload does not exist.')
            return
        }
        if (request.method === 'DELETE') {
            this.#uploads.delete(uploadId)
            return void response.writeHead(204).end()
        }
        if (request.method === 'PUT') {
            const etag = `"${createHash('md5').update(body).digest('hex')}"`
            upload.parts.set(Number(query.get('partNumber')), { ...this.#store(body, upload.contentType), etag })
            return void response.writeHead(200, { etag }).end()
        }
        const manifest = new TextDecoder().decode(body)
        const listed = [...manifest.matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]*)<\/ETag>/g)].map(([, number, etag]) => ({
            number: Number(number),
            etag: etag!.replace(/&quot;/g, '"'),
        }))
        const parts = listed.map(({ number, etag }) => {
            const part = upload.parts.get(number)
            return part !== undefined && part.etag === etag ? part : null
        })
        if (parts.some((part) => part === null)) {
            xml(response, 200, '<Error><Code>InvalidPart</Code><Message>A part is missing or its ETag differs.</Message></Error>')
            return
        }
        const minimum = this.#options.minPartSize ?? 0
        if (parts.slice(0, -1).some((part) => part!.size < minimum)) {
            error(response, 400, 'EntityTooSmall', 'A part is smaller than the minimum.')
            return
        }
        const size = parts.reduce((total, part) => total + part!.size, 0)
        const bytes = this.#options.discardBodies === true ? null : Buffer.concat(parts.map((part) => part!.bytes!))
        this.objects.set(upload.key, {
            bytes,
            size,
            sha256: bytes === null ? '' : createHash('sha256').update(bytes).digest('hex'),
            contentType: upload.contentType,
            lastModified: this.now(),
        })
        this.#uploads.delete(uploadId)
        xml(response, 200, `<CompleteMultipartUploadResult><Key>${escapeXml(upload.key)}</Key></CompleteMultipartUploadResult>`)
    }
}
