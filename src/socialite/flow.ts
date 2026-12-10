// The provider's side of a sign-in: the requests to its token, profile and discovery endpoints, read with a size limit,
// and the checks of the ID token an OpenID Connect provider returns.
import { timingSafeEqual } from 'node:crypto'
import { MimarError } from '../errors/index.ts'
import { type HttpResponse, http } from '../http-client/index.ts'
import { now } from '../time/index.ts'
import { ProviderError } from './errors.ts'

/** The most a provider's answer may hold: 1 MB. Token responses and profiles are a few kilobytes. */
export const maxResponseBytes = 1024 * 1024

/** How long one request to a provider may take. */
const requestTimeout = '15s'

/** How far past its expiry an ID token is still taken, for clocks that differ a little. */
const expiryLeewaySeconds = 60

/** What the token endpoint issued. */
export interface IssuedTokens {
    readonly accessToken: string
    readonly refreshToken: string | null
    /** Seconds until the access token expires, when the provider says. */
    readonly expiresIn: number | null
    /** The scopes granted, as the provider lists them. */
    readonly scopes: readonly string[]
    /** An OpenID Connect provider's ID token, still encoded. */
    readonly idToken: string | null
    /** The whole token response. */
    readonly raw: Readonly<Record<string, unknown>>
}

/** Whether two secrets are equal, in a time that does not depend on where they differ. */
export function sameSecret(a: string, b: string): boolean {
    const left = Buffer.from(a)
    const right = Buffer.from(b)
    return left.length === right.length && timingSafeEqual(left, right)
}

/** An absolute http or https URL, or a MimarError that names `what`. */
export function absoluteUrl(url: unknown, what: string): URL {
    const parsed = typeof url === 'string' ? URL.parse(url) : null
    if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
        throw new MimarError(
            'E_SOCIALITE_INVALID_URL',
            `${what} must be an absolute http or https URL, not ${JSON.stringify(typeof url === 'string' ? url.slice(0, 100) : url)}.`,
        )
    }
    return parsed
}

/** A provider's text for a log line: at most 200 characters, on one line. */
function excerpt(text: string): string {
    const line = text.replace(/\s+/g, ' ').trim()
    return line.length > 200 ? `${line.slice(0, 200)}…` : line
}

function unreachable(provider: string, label: string, what: string, error: unknown): ProviderError {
    const reason = error instanceof Error ? error.message : String(error)
    return new ProviderError(provider, `${label}'s ${what} could not be reached: ${reason}`, { cause: error })
}

/** The body of a provider's answer as text, refused past `maxResponseBytes`. */
export async function readLimited(provider: string, label: string, what: string, response: HttpResponse): Promise<string> {
    const tooLarge = () =>
        new ProviderError(provider, `${label}'s ${what} answered with more than 1 MB, which is more than any answer it should give.`)
    const stream = response.stream()
    const declared = Number(response.headers.get('content-length') ?? Number.NaN)
    if (declared > maxResponseBytes) {
        await stream.cancel().catch(() => {})
        throw tooLarge()
    }
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>
        try {
            chunk = await reader.read()
        } catch (error) {
            throw unreachable(provider, label, what, error)
        }
        if (chunk.done) break
        total += chunk.value.byteLength
        if (total > maxResponseBytes) {
            await reader.cancel().catch(() => {})
            throw tooLarge()
        }
        chunks.push(chunk.value)
    }
    return Buffer.concat(chunks).toString('utf8')
}

/** Sends a request to a provider; a failure to reach it becomes a ProviderError. */
async function send(provider: string, label: string, what: string, request: () => Promise<HttpResponse>): Promise<HttpResponse> {
    try {
        return await request()
    } catch (error) {
        throw unreachable(provider, label, what, error)
    }
}

export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A token response: JSON, or the form encoding some providers still answer with. */
function parseTokenResponse(body: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(body)
        return isObject(parsed) ? parsed : null
    } catch {
        if (!/^[\w.~%+-]+=/.test(body.trim())) return null
        return Object.fromEntries(new URLSearchParams(body.trim()))
    }
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

/** A client ID and secret sent in an `Authorization: Basic` header, as some token endpoints require. */
export interface BasicClient {
    readonly id: string
    readonly secret: string
}

/**
 * Trades the callback's code for tokens at the token endpoint. With `basic`, the client authenticates with a Basic
 * header instead of a secret in the form. The ID and secret go in as they are, as the providers that need it expect.
 */
export async function exchange(
    provider: string,
    label: string,
    tokenUrl: string,
    form: Readonly<Record<string, string>>,
    basic: BasicClient | null = null,
): Promise<IssuedTokens> {
    const what = 'token endpoint'
    const client = basic === null ? http : http.withBasicAuth(basic.id, basic.secret)
    const response = await send(provider, label, what, () => client.timeout(requestTimeout).acceptJson().post(tokenUrl, { form }))
    const body = await readLimited(provider, label, what, response)
    const parsed = parseTokenResponse(body)
    const error = textOf(parsed?.error)
    if (error !== null) {
        const description = textOf(parsed?.error_description)
        throw new ProviderError(
            provider,
            `${label} refused the token exchange with HTTP ${response.status}: ${excerpt(description === null ? error : `${error}: ${description}`)}.`,
        )
    }
    if (!response.ok) {
        throw new ProviderError(
            provider,
            `${label} refused the token exchange with HTTP ${response.status}: ${excerpt(body) || 'no body'}.`,
        )
    }
    const accessToken = textOf(parsed?.access_token)
    if (parsed === null || accessToken === null) {
        throw new ProviderError(provider, `${label}'s token response has no access token: ${excerpt(body) || 'no body'}.`)
    }
    const expires = Number(parsed.expires_in)
    return Object.freeze({
        accessToken,
        refreshToken: textOf(parsed.refresh_token),
        expiresIn: Number.isFinite(expires) && expires > 0 ? expires : null,
        scopes: Object.freeze((textOf(parsed.scope) ?? '').split(/[\s,]+/).filter(Boolean)),
        idToken: textOf(parsed.id_token),
        raw: Object.freeze({ ...parsed }),
    })
}

/** Gets JSON from a provider's API as the user, such as their profile. */
export async function getJson(
    provider: string,
    label: string,
    what: string,
    url: string,
    token: string,
    headers: Readonly<Record<string, string>> = {},
): Promise<unknown> {
    const response = await send(provider, label, what, () =>
        http.timeout(requestTimeout).acceptJson().withHeaders(headers).withToken(token).get(url),
    )
    const body = await readLimited(provider, label, what, response)
    if (!response.ok)
        throw new ProviderError(provider, `${label}'s ${what} answered HTTP ${response.status}: ${excerpt(body) || 'no body'}.`)
    try {
        return JSON.parse(body) as unknown
    } catch {
        throw new ProviderError(provider, `${label}'s ${what} did not answer with JSON: ${excerpt(body) || 'no body'}.`)
    }
}

/** Gets a JSON object from a provider's API; anything else is a ProviderError. */
export async function getObject(
    provider: string,
    label: string,
    what: string,
    url: string,
    token: string,
    headers: Readonly<Record<string, string>> = {},
): Promise<Record<string, unknown>> {
    const value = await getJson(provider, label, what, url, token, headers)
    if (!isObject(value)) throw new ProviderError(provider, `${label}'s ${what} did not answer with a JSON object.`)
    return value
}

/** What an OpenID Connect provider's discovery document says, as social login uses it. */
export interface Discovery {
    readonly issuer: string
    readonly authorize: string
    readonly token: string
    readonly userInfo: string | null
}

/** Reads `<issuer>/.well-known/openid-configuration`. Its issuer must be the one configured, character for character. */
export async function discover(provider: string, label: string, issuer: string): Promise<Discovery> {
    const what = 'discovery document'
    const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
    const response = await send(provider, label, what, () => http.timeout(requestTimeout).acceptJson().get(url))
    const body = await readLimited(provider, label, what, response)
    if (!response.ok) throw new ProviderError(provider, `${label}'s ${what} at ${url} answered HTTP ${response.status}.`)
    let document: unknown
    try {
        document = JSON.parse(body)
    } catch {
        throw new ProviderError(provider, `${label}'s ${what} at ${url} is not JSON.`)
    }
    if (!isObject(document)) throw new ProviderError(provider, `${label}'s ${what} at ${url} is not a JSON object.`)
    if (document.issuer !== issuer) {
        throw new ProviderError(
            provider,
            `${label}'s ${what} names the issuer ${JSON.stringify(document.issuer)}, not ${JSON.stringify(issuer)}. Configure the issuer exactly as the provider writes it.`,
        )
    }
    const endpoint = (key: string): string => {
        try {
            return absoluteUrl(document[key], `The ${key} of ${label}'s ${what}`).href
        } catch (error) {
            throw new ProviderError(provider, (error as Error).message)
        }
    }
    return Object.freeze({
        issuer,
        authorize: endpoint('authorization_endpoint'),
        token: endpoint('token_endpoint'),
        userInfo: document.userinfo_endpoint === undefined ? null : endpoint('userinfo_endpoint'),
    })
}

/** What an ID token must say: who issued it, that it is for this application, and the sign-in it belongs to. */
export interface IdTokenExpectations {
    /** The issuers accepted for these claims (Microsoft's depends on the tenant the token names). */
    readonly issuers: (claims: Readonly<Record<string, unknown>>) => Promise<readonly string[]>
    readonly clientId: string
    /** The nonce the sign-in sent, or null for a stateless sign-in, which sent none. */
    readonly nonce: string | null
}

/**
 * The claims of an ID token, checked: issuer, audience, authorized party, expiry, nonce and subject. The token came
 * straight from the token endpoint over the connection the application opened, so, as OpenID Connect Core 3.1.3.7
 * allows, its signature is not checked.
 */
export async function checkIdToken(
    provider: string,
    label: string,
    idToken: string | null,
    expect: IdTokenExpectations,
): Promise<Readonly<Record<string, unknown>>> {
    const refuse = (reason: string) => new ProviderError(provider, `${label}'s ID token ${reason}`)
    const parts = idToken?.split('.') ?? []
    if (idToken === null || parts.length !== 3) throw refuse(idToken === null ? 'is missing from the token response.' : 'is not a JWT.')
    let claims: unknown
    try {
        claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'))
    } catch {
        throw refuse('has claims that are not JSON.')
    }
    if (!isObject(claims)) throw refuse('has claims that are not a JSON object.')
    const issuers = await expect.issuers(claims)
    if (typeof claims.iss !== 'string' || !issuers.includes(claims.iss)) {
        const expected = issuers.map((issuer) => JSON.stringify(issuer)).join(' or ')
        throw refuse(
            `was issued by ${JSON.stringify(claims.iss)}, ${expected === '' ? 'which this application does not accept' : `not ${expected}`}.`,
        )
    }
    const audience = typeof claims.aud === 'string' ? [claims.aud] : Array.isArray(claims.aud) ? claims.aud : []
    if (!audience.includes(expect.clientId)) throw refuse(`is for ${JSON.stringify(claims.aud)}, not this application's client ID.`)
    if ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== expect.clientId) {
        throw refuse(`was authorized for ${JSON.stringify(claims.azp)}, not this application's client ID.`)
    }
    if (typeof claims.exp !== 'number' || claims.exp + expiryLeewaySeconds < now().epochMilliseconds / 1000) {
        throw refuse('has expired.')
    }
    if (expect.nonce !== null && (typeof claims.nonce !== 'string' || !sameSecret(claims.nonce, expect.nonce))) {
        throw refuse('belongs to another sign-in: its nonce is not the one this sign-in sent.')
    }
    if (textOf(claims.sub) === null) throw refuse('has no subject (sub).')
    return Object.freeze(claims)
}
