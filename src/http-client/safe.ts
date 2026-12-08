// `http.safe()`: requests to URLs a user supplied (webhooks, link previews). The host is resolved once, every address
// it resolves to is checked, and the connection is made to a checked address: the lookup that checks is the lookup that
// connects, so a DNS answer that changes between the check and the connection (DNS rebinding) cannot reach a private
// address. Redirects are followed one hop at a time and each hop is checked the same way.
//
// The built-in fetch resolves hosts itself and offers no way to choose the address it connects to without undici's
// Agent, which is not a dependency, so this transport is written on node:http and node:https.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { type ClientRequest, type IncomingMessage, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP, type Socket } from 'node:net'
import { Readable } from 'node:stream'
import zlib from 'node:zlib'
import { BlockedRequestError, ConnectionError, TimeoutError } from './errors.ts'
import type { BodyValue, Transport, TransportRequest, TransportResponse } from './transport.ts'

/** Resolves a host name to every address it has, as `dns.lookup(host, { all: true })` does. */
export type ResolveHost = (hostname: string) => Promise<readonly LookupAddress[]>

/** What the safe transport may connect to. */
export interface AddressPolicy {
    /** Why `address` may not be reached, or null when it may. */
    refuse(address: string): string | null
}

const resolveWithDns: ResolveHost = (hostname) =>
    new Promise((resolve, reject) => {
        dnsLookup(hostname, { all: true, order: 'verbatim' }, (error, addresses) => (error ? reject(error) : resolve(addresses)))
    })

// Every range that is not the public internet, from the IANA special-purpose registries (RFC 6890 and its updates), and
// the cloud platform addresses that sit in public space.
const blockedV4: readonly [string, number, string][] = [
    ['0.0.0.0', 8, 'a "this network" address'],
    ['10.0.0.0', 8, 'a private address'],
    ['100.64.0.0', 10, 'a shared (carrier-grade NAT) address'],
    ['127.0.0.0', 8, 'a loopback address'],
    ['169.254.0.0', 16, 'a link-local address, where cloud metadata services listen'],
    ['172.16.0.0', 12, 'a private address'],
    ['192.0.0.0', 24, 'an IETF protocol address'],
    ['192.0.2.0', 24, 'a documentation address'],
    ['192.88.99.0', 24, 'a 6to4 relay address'],
    ['192.168.0.0', 16, 'a private address'],
    ['198.18.0.0', 15, 'a benchmarking address'],
    ['198.51.100.0', 24, 'a documentation address'],
    ['203.0.113.0', 24, 'a documentation address'],
    ['224.0.0.0', 4, 'a multicast address'],
    ['240.0.0.0', 4, 'a reserved address'],
    ['168.63.129.16', 32, 'an Azure platform address, which serves virtual machines their configuration'],
]
const blockedV6: readonly [string, number, string][] = [
    ['::', 96, 'an unspecified, loopback or IPv4-compatible address'],
    ['::ffff:0:0:0', 96, 'an IPv4-translated address'],
    ['64:ff9b:1::', 48, 'a local-use NAT64 address'],
    ['100::', 64, 'a discard address'],
    ['2001::', 32, 'a Teredo address'],
    ['2001:2::', 48, 'a benchmarking address'],
    ['2001:10::', 28, 'an ORCHID address'],
    ['2001:20::', 28, 'an ORCHID address'],
    ['2001:db8::', 32, 'a documentation address'],
    ['3fff::', 20, 'a documentation address'],
    ['5f00::', 16, 'a segment routing address'],
    ['fc00::', 7, 'a unique local (private) address, where cloud metadata services listen'],
    ['fe80::', 10, 'a link-local address'],
    ['fec0::', 10, 'a site-local address'],
    ['ff00::', 8, 'a multicast address'],
]

/** The eight 16-bit groups of an IPv6 address written without a zone; null for anything else, which is refused. */
function ipv6Groups(address: string): number[] | null {
    let text = address
    // An embedded dotted IPv4 tail (`::ffff:1.2.3.4`) becomes two groups.
    const dotted = /:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
    if (dotted) {
        const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number]
        if (a > 255 || b > 255 || c > 255 || d > 255) return null
        text = `${text.slice(0, dotted.index + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
    }
    const halves = text.split('::')
    if (halves.length > 2) return null
    const [head = '', tail] = halves as [string, string | undefined]
    const left = head === '' ? [] : head.split(':')
    const right = tail === undefined || tail === '' ? [] : tail.split(':')
    const missing = tail === undefined ? 0 : 8 - left.length - right.length
    const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right]
    // Number.parseInt would read `1%eth0` or `12x` as a number, so every group must be 1 to 4 hex digits.
    if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null
    return groups.map((group) => Number.parseInt(group, 16))
}

/** The IPv4 address an IPv6 address carries in groups `from` and `from + 1`. */
function embeddedV4(groups: readonly number[], from: number): string {
    const high = groups[from]!
    const low = groups[from + 1]!
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

/** Refuses every address that is not on the public internet. */
export function publicAddressesOnly(): AddressPolicy {
    const v4 = new BlockList()
    const v6 = new BlockList()
    const reasons: [BlockList, string][] = []
    for (const [network, prefix, reason] of blockedV4) {
        const list = new BlockList()
        list.addSubnet(network, prefix, 'ipv4')
        v4.addSubnet(network, prefix, 'ipv4')
        reasons.push([list, reason])
    }
    for (const [network, prefix, reason] of blockedV6) {
        const list = new BlockList()
        list.addSubnet(network, prefix, 'ipv6')
        v6.addSubnet(network, prefix, 'ipv6')
        reasons.push([list, reason])
    }
    const reasonFor = (address: string, family: 'ipv4' | 'ipv6'): string => {
        for (const [list, reason] of reasons) if (list.check(address, family)) return reason
        return 'a reserved address'
    }
    const refuseV4 = (address: string): string | null => (v4.check(address, 'ipv4') ? reasonFor(address, 'ipv4') : null)
    return Object.freeze({
        refuse(address: string): string | null {
            const family = isIP(address)
            if (family === 4) return refuseV4(address)
            if (family !== 6) return 'not an IP address'
            // A zone (`fe80::1%eth0`) only says which interface reaches the address, so the address alone decides.
            const bare = address.split('%')[0]!.toLowerCase()
            const groups = ipv6Groups(bare)
            if (groups === null) return 'not an IP address'
            // IPv4-mapped (::ffff:0:0/96), NAT64 (64:ff9b::/96) and 6to4 (2002::/16) addresses reach an IPv4 address,
            // which decides.
            if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) return refuseV4(embeddedV4(groups, 6))
            if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0)) {
                return refuseV4(embeddedV4(groups, 6))
            }
            if (groups[0] === 0x2002) return refuseV4(embeddedV4(groups, 1))
            return v6.check(bare, 'ipv6') ? reasonFor(bare, 'ipv6') : null
        },
    })
}

/** The host of a URL without the brackets of an IPv6 literal. */
function hostOf(url: URL): string {
    return url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
}

/**
 * Checks what can be checked without resolving: the scheme, an IP address written as the host, and `localhost`.
 * `http.fake()` runs this for `http.safe()` requests, so a test can see a refusal without DNS.
 */
export function checkUrlWithoutResolving(url: URL, policy: AddressPolicy): void {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new BlockedRequestError(url, `only http and https URLs can be requested, not ${url.protocol.slice(0, -1)}.`)
    }
    const host = hostOf(url)
    if (isIP(host) !== 0) {
        const reason = policy.refuse(host)
        if (reason !== null) throw new BlockedRequestError(url, `${host} is ${reason}.`)
        return
    }
    const name = host.toLowerCase().replace(/\.$/, '')
    if (name === 'localhost' || name.endsWith('.localhost')) throw new BlockedRequestError(url, `${host} is a loopback host.`)
}

export interface SafeTransportOptions {
    readonly policy: AddressPolicy
    readonly resolve?: ResolveHost
    /** How long connecting may take. Default 10 seconds. */
    readonly connectTimeout?: number
    /** How many redirects to follow. Default 10. */
    readonly maxRedirects?: number
}

const redirectStatuses: readonly number[] = Object.freeze([301, 302, 303, 307, 308])

/** Turns a body into a stream and its content type, as fetch would send it. */
function encode(body: BodyValue): { stream: ReadableStream<Uint8Array> | null; contentType: string | null } {
    const response = new Response(body)
    return { stream: response.body, contentType: response.headers.get('content-type') }
}

/** Decodes the body as fetch does, so both transports give the same bytes. */
function decoded(message: IncomingMessage): Readable {
    const encoding = (message.headers['content-encoding'] ?? '').trim().toLowerCase()
    const decoder =
        encoding === 'gzip' || encoding === 'x-gzip'
            ? zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH })
            : encoding === 'deflate'
              ? zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH })
              : encoding === 'br'
                ? zlib.createBrotliDecompress({ finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })
                : encoding === 'zstd'
                  ? zlib.createZstdDecompress()
                  : null
    if (decoder === null) return message
    message.on('error', (error) => decoder.destroy(error))
    return message.pipe(decoder)
}

function headersOf(message: IncomingMessage): Headers {
    const headers = new Headers()
    for (let index = 0; index + 1 < message.rawHeaders.length; index += 2) {
        headers.append(message.rawHeaders[index]!, message.rawHeaders[index + 1]!)
    }
    return headers
}

/** The safe transport. Every address it connects to has passed `policy`. */
export function safeTransport(options: SafeTransportOptions): Transport {
    const resolve = options.resolve ?? resolveWithDns
    const connectTimeout = options.connectTimeout ?? 10_000
    const maxRedirects = options.maxRedirects ?? 10

    const exchange = (request: TransportRequest, url: URL, method: string, headers: Headers, body: BodyValue | null) =>
        new Promise<IncomingMessage>((resolveResponse, reject) => {
            checkUrlWithoutResolving(url, options.policy)
            const encoded = body === null ? null : encode(body)
            const outgoing = new Headers(headers)
            if (encoded?.contentType && !outgoing.has('content-type')) outgoing.set('content-type', encoded.contentType)
            if (!outgoing.has('accept-encoding')) outgoing.set('accept-encoding', 'gzip, deflate, br, zstd')
            if (encoded === null || encoded.stream === null) {
                if (method !== 'GET' && method !== 'HEAD' && !outgoing.has('content-length')) outgoing.set('content-length', '0')
            } else if (typeof body === 'string' || body instanceof Uint8Array || body instanceof URLSearchParams) {
                outgoing.set(
                    'content-length',
                    String(Buffer.byteLength(typeof body === 'string' || body instanceof URLSearchParams ? String(body) : body)),
                )
            }

            const pinned = (
                hostname: string,
                lookupOptions: { all?: boolean },
                callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void,
            ) => {
                resolve(hostname).then(
                    (addresses) => {
                        if (addresses.length === 0) return callback(new ConnectionError(`${hostname} has no address.`), '', 0)
                        for (const { address } of addresses) {
                            const reason = options.policy.refuse(address)
                            if (reason !== null)
                                return callback(new BlockedRequestError(url, `${hostname} resolves to ${address}, ${reason}.`), '', 0)
                        }
                        if (lookupOptions.all) return callback(null, [...addresses])
                        return callback(null, addresses[0]!.address, addresses[0]!.family)
                    },
                    (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), '', 0),
                )
            }

            const send = url.protocol === 'https:' ? httpsRequest : httpRequest
            const outgoingRequest: ClientRequest = send(url, {
                method,
                headers: Object.fromEntries(outgoing),
                agent: false,
                lookup: pinned as never, // node's LookupFunction overloads cannot be written as one function type
                signal: request.signal,
            })
            const connecting = setTimeout(() => {
                outgoingRequest.destroy(new TimeoutError(`The request to ${url.host} could not connect within ${connectTimeout / 1000}s.`))
            }, connectTimeout)
            outgoingRequest.on('socket', (socket: Socket) => {
                const connected = () => {
                    clearTimeout(connecting)
                    // The lookup checked every address it returned; this checks the address the socket really reached.
                    const reason = socket.remoteAddress === undefined ? null : options.policy.refuse(socket.remoteAddress)
                    if (reason !== null)
                        outgoingRequest.destroy(new BlockedRequestError(url, `it connected to ${socket.remoteAddress}, ${reason}.`))
                }
                if (socket.connecting) socket.once('connect', connected)
                else connected()
            })
            outgoingRequest.on('response', (message) => {
                clearTimeout(connecting)
                resolveResponse(message)
            })
            outgoingRequest.on('error', (error) => {
                clearTimeout(connecting)
                reject(error)
            })
            if (encoded?.stream) {
                Readable.fromWeb(encoded.stream as never)
                    .on('error', (error) => outgoingRequest.destroy(error))
                    .pipe(outgoingRequest)
            } else outgoingRequest.end()
        })

    return async (request) => {
        let url = request.url
        let method = request.method
        let headers = new Headers(request.headers)
        let body = request.body
        for (let redirects = 0; ; redirects++) {
            const message = await exchange(request, url, method, headers, body)
            const status = message.statusCode ?? 0
            const location = message.headers.location
            if (!redirectStatuses.includes(status) || location === undefined) {
                const response: TransportResponse = {
                    status,
                    statusText: message.statusMessage ?? '',
                    headers: headersOf(message),
                    url: url.href,
                    body:
                        method === 'HEAD' || status === 204 || status === 304
                            ? null
                            : (Readable.toWeb(decoded(message)) as ReadableStream<Uint8Array>),
                }
                if (response.body === null) message.resume()
                return response
            }
            // A redirect's body is never read: destroying the response closes its connection (none is reused), so a body
            // that never ends is neither downloaded nor left open past the request's timeout and size limit.
            message.destroy()
            if (redirects >= maxRedirects)
                throw new ConnectionError(`The request to ${url.host} was redirected more than ${maxRedirects} times.`)
            const next = URL.parse(location, url)
            if (next === null) throw new ConnectionError(`The request to ${url.host} was redirected to an invalid URL.`)
            if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
                if (method !== 'HEAD') method = 'GET'
                body = null
                for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location'])
                    headers.delete(name)
            } else if (body instanceof ReadableStream) {
                throw new ConnectionError(`The request to ${url.host} was redirected, and its stream body cannot be sent again.`)
            }
            // Credentials go only to the origin they were given for, as fetch does.
            if (next.origin !== url.origin) {
                headers = new Headers(headers)
                for (const name of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(name)
            }
            url = next
        }
    }
}
