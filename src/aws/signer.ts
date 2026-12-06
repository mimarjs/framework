// AWS Signature Version 4, for the AWS services the framework calls with fetch (SQS here; S3 and SES use it too).
// It signs every header it is given, the query, and the body's hash, as AWS's published test suite expects:
// https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
import { createHash, createHmac } from 'node:crypto'

/** The keys a request is signed with. */
export interface AwsCredentials {
    readonly accessKeyId: string
    readonly secretAccessKey: string
    /** The token of temporary credentials, sent as `x-amz-security-token`. */
    readonly sessionToken?: string | null
}

export interface AwsRequest {
    readonly method: string
    /** The full URL. Its path is signed as written: `..` and repeated slashes stay unless `normalizePath` is set. */
    readonly url: string
    /** The headers to sign and send; a list for a header that repeats. `host` defaults to the URL's. */
    readonly headers?: Readonly<Record<string, string | readonly string[]>>
    readonly body?: string | Uint8Array
}

export interface AwsSigningOptions {
    /** The region the request goes to, such as `us-east-1`. */
    readonly region: string
    /** The service's signing name, such as `sqs`, `s3` or `ses`. */
    readonly service: string
    readonly credentials: AwsCredentials
    /** When the request is signed. AWS refuses a signature more than five minutes from its own clock. */
    readonly at: Temporal.Instant
    /** Sends the body's hash in `x-amz-content-sha256` and signs it, as S3 requires. */
    readonly signBody?: boolean
    /** Signs the path with its `.` and `..` segments resolved and repeated slashes merged, as fetch sends it. S3 signs the path as written. Default true. */
    readonly normalizePath?: boolean
}

export interface SignedAwsRequest {
    /** The headers to send: the request's own (but `host`, which fetch sets), `x-amz-date`, the token, the body hash and `authorization`. */
    readonly headers: Record<string, string>
    readonly canonicalRequest: string
    readonly stringToSign: string
    readonly signature: string
}

/** Percent-encodes every byte but the unreserved characters (`A-Z a-z 0-9 - . _ ~`), as SigV4 requires. */
export function awsEncode(value: string): string {
    let encoded = ''
    for (const byte of new TextEncoder().encode(value)) {
        const character = String.fromCharCode(byte)
        encoded += /[A-Za-z0-9\-._~]/.test(character) ? character : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    }
    return encoded
}

/** Decodes percent-escapes, leaving a malformed one as it is. `+` is a plus sign, not a space. */
function decode(value: string): string {
    try {
        return decodeURIComponent(value)
    } catch {
        return value
    }
}

function sha256(data: string | Uint8Array): string {
    return createHash('sha256').update(data).digest('hex')
}

function hmac(key: string | Buffer, data: string): Buffer {
    return createHmac('sha256', key).update(data).digest()
}

/** The URL's parts as written, without the parsing that would resolve `..` segments. */
function split(url: string): { host: string; path: string; query: string } {
    const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/i.exec(url)
    if (match === null) throw new TypeError(`Cannot sign "${url}": it is not an absolute URL.`)
    const authority = match[1]!
    return { host: authority.slice(authority.lastIndexOf('@') + 1), path: match[2]!, query: match[3] ?? '' }
}

function canonicalPath(path: string, normalize: boolean): string {
    if (path === '') return '/'
    let segments = path.split('/').slice(1)
    if (normalize) {
        const kept: string[] = []
        for (const segment of segments) {
            if (segment === '' || segment === '.') continue
            if (segment === '..') kept.pop()
            else kept.push(segment)
        }
        const last = segments.at(-1)
        const trailing = kept.length > 0 && (last === '' || last === '.' || last === '..')
        segments = trailing ? [...kept, ''] : kept
    }
    return `/${segments.map((segment) => awsEncode(decode(segment))).join('/')}`
}

function canonicalQuery(query: string): string {
    if (query === '') return ''
    return query
        .split('&')
        .filter((pair) => pair !== '')
        .map((pair) => {
            const at = pair.indexOf('=')
            const [name, value] = at === -1 ? [pair, ''] : [pair.slice(0, at), pair.slice(at + 1)]
            return [awsEncode(decode(name)), awsEncode(decode(value))] as const
        })
        .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1))
        .map(([name, value]) => `${name}=${value}`)
        .join('&')
}

/** `20150830T123600Z`, the form `x-amz-date` takes. */
export function amzDate(at: Temporal.Instant): string {
    return `${at.toString({ smallestUnit: 'second' }).replace(/[-:]/g, '').slice(0, 15)}Z`
}

/** The key that signs requests to `service` in `region` on `day` (YYYYMMDD). */
export function signingKey(secretAccessKey: string, day: string, region: string, service: string): Buffer {
    return hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request')
}

/**
 * Signs a request: `fetch(request.url, { method, headers: signAwsRequest(request, options).headers, body })`.
 * Its result also holds the canonical request and the string to sign, for messages and tests.
 */
export function signAwsRequest(request: AwsRequest, options: AwsSigningOptions): SignedAwsRequest {
    const { host, path, query } = split(request.url)
    const stamp = amzDate(options.at)
    const payloadHash = sha256(request.body ?? '')
    const sent: Record<string, string> = {}
    const signed = new Map<string, string[]>()
    const add = (name: string, value: string | readonly string[], send: boolean) => {
        const values = typeof value === 'string' ? [value] : [...value]
        const lower = name.toLowerCase()
        signed.set(lower, [...(signed.get(lower) ?? []), ...values])
        if (send && lower !== 'host') sent[name] = values.join(',')
    }
    for (const [name, value] of Object.entries(request.headers ?? {})) add(name, value, true)
    if (!signed.has('host')) add('host', host, false)
    add('x-amz-date', stamp, true)
    const token = options.credentials.sessionToken
    if (token !== undefined && token !== null && token !== '') add('x-amz-security-token', token, true)
    if (options.signBody === true) add('x-amz-content-sha256', payloadHash, true)

    const names = [...signed.keys()].sort()
    const headerLines = names.map(
        (name) =>
            `${name}:${signed
                .get(name)!
                .map((value) => value.trim().replace(/\s+/g, ' '))
                .join(',')}\n`,
    )
    const signedHeaders = names.join(';')
    const canonicalRequest = [
        request.method.toUpperCase(),
        canonicalPath(path, options.normalizePath ?? true),
        canonicalQuery(query),
        headerLines.join(''),
        signedHeaders,
        payloadHash,
    ].join('\n')
    const day = stamp.slice(0, 8)
    const scope = `${day}/${options.region}/${options.service}/aws4_request`
    const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n')
    const signature = createHmac('sha256', signingKey(options.credentials.secretAccessKey, day, options.region, options.service))
        .update(stringToSign)
        .digest('hex')
    sent.authorization = `AWS4-HMAC-SHA256 Credential=${options.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    return { headers: sent, canonicalRequest, stringToSign, signature }
}

export interface AwsPresignOptions {
    readonly region: string
    readonly service: string
    readonly credentials: AwsCredentials
    /** When the URL is signed: its lifetime counts from here. */
    readonly at: Temporal.Instant
    /** How long the URL works, in seconds. S3 accepts at most 604800 (7 days). */
    readonly expires: number
    /** As for signAwsRequest. S3 signs the path as written. Default true. */
    readonly normalizePath?: boolean
}

/**
 * A URL that carries its own signature in the query (a presigned URL): anyone holding it can make this one request
 * until it expires. Headers given are signed, and the request must send them. The body is not signed.
 */
export function presignAwsUrl(
    request: { readonly method: string; readonly url: string; readonly headers?: Readonly<Record<string, string>> },
    options: AwsPresignOptions,
): string {
    const { host, path, query } = split(request.url)
    const stamp = amzDate(options.at)
    const day = stamp.slice(0, 8)
    const scope = `${day}/${options.region}/${options.service}/aws4_request`
    const headers = new Map<string, string>([['host', host]])
    for (const [name, value] of Object.entries(request.headers ?? {})) headers.set(name.toLowerCase(), value)
    const names = [...headers.keys()].sort()
    const signedHeaders = names.join(';')
    const added: [string, string][] = [
        ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
        ['X-Amz-Credential', `${options.credentials.accessKeyId}/${scope}`],
        ['X-Amz-Date', stamp],
        ['X-Amz-Expires', String(options.expires)],
        ['X-Amz-SignedHeaders', signedHeaders],
    ]
    const token = options.credentials.sessionToken
    if (token !== undefined && token !== null && token !== '') added.push(['X-Amz-Security-Token', token])
    const extra = added.map(([name, value]) => `${awsEncode(name)}=${awsEncode(value)}`).join('&')
    const fullQuery = query === '' ? extra : `${query}&${extra}`
    const canonicalRequest = [
        request.method.toUpperCase(),
        canonicalPath(path, options.normalizePath ?? true),
        canonicalQuery(fullQuery),
        names.map((name) => `${name}:${headers.get(name)!.trim().replace(/\s+/g, ' ')}\n`).join(''),
        signedHeaders,
        'UNSIGNED-PAYLOAD',
    ].join('\n')
    const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonicalRequest)].join('\n')
    const signature = createHmac('sha256', signingKey(options.credentials.secretAccessKey, day, options.region, options.service))
        .update(stringToSign)
        .digest('hex')
    const base = request.url.replace(/[?#].*$/, '')
    return `${base}?${fullQuery}&X-Amz-Signature=${signature}`
}
