// A local identity provider for the social login tests: OpenID Connect discovery, an authorization endpoint that hands
// out codes, a token endpoint that checks the client, the redirect URI and PKCE as real providers do, and a user info
// endpoint. Its knobs make it misbehave in the ways a test needs: another nonce or issuer in the ID token, a denial, an
// answer too large to read.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface IdentityUser {
    readonly sub: string
    readonly name?: string
    readonly email?: string
    readonly email_verified?: boolean | string
    readonly preferred_username?: string
    readonly picture?: string
    readonly [claim: string]: unknown
}

/** A code the authorization endpoint handed out, and what it was bound to. */
interface IssuedCode {
    readonly clientId: string
    readonly redirectUri: string
    readonly challenge: string | null
    readonly method: string | null
    readonly nonce: string | null
    readonly scope: string
    used: boolean
}

export interface IdentityProviderOptions {
    readonly clientId?: string
    readonly clientSecret?: string
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url')

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): ServerResponse {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    response.writeHead(status, { 'content-type': 'application/json', ...headers })
    return response.end(text)
}

async function readBody(request: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString('utf8')
}

/** The emulator. `await IdentityProvider.start()`, then point `socialite.oidc({ issuer: provider.issuer })` at it. */
export class IdentityProvider {
    readonly clientId: string
    readonly clientSecret: string
    readonly #server: Server
    issuer = ''
    /** The user who signs in. */
    user: IdentityUser = { sub: 'user-1', name: 'Ada Lovelace', email: 'ada@example.com', email_verified: true, preferred_username: 'ada' }
    /** Claims to put in the next ID tokens over the real ones: `{ nonce: 'other' }`. */
    idTokenClaims: Record<string, unknown> = {}
    /** Claims the user info endpoint answers with over the user's. */
    userInfoClaims: Record<string, unknown> = {}
    /** The issuer the discovery document names, when it should not be the real one. */
    discoveryIssuer: string | null = null
    /** Whether the discovery document names a user info endpoint. */
    userInfo = true
    /** The user declines at the authorization endpoint. */
    deny = false
    /** Bytes of padding in the token response, to make it too large; `chunked` leaves Content-Length out. */
    tokenPadding: { bytes: number; chunked: boolean } | null = null
    /** The token requests received, as forms. */
    readonly tokenRequests: URLSearchParams[] = []
    /** The authorization requests received. */
    readonly authorizeRequests: URL[] = []
    /** The Authorization header of each token request, or null. */
    readonly tokenAuthorizations: (string | null)[] = []
    /** How many times the discovery document was read. */
    discoveries = 0
    readonly #codes = new Map<string, IssuedCode>()

    private constructor(options: IdentityProviderOptions) {
        this.clientId = options.clientId ?? 'client-1'
        this.clientSecret = options.clientSecret ?? 'secret-1'
        this.#server = createServer((request, response) => {
            this.#handle(request, response).catch((error: unknown) =>
                send(response, 500, { error: 'server_error', error_description: String(error) }),
            )
        })
    }

    static async start(options: IdentityProviderOptions = {}): Promise<IdentityProvider> {
        const provider = new IdentityProvider(options)
        await new Promise<void>((resolve) => provider.#server.listen(0, '127.0.0.1', resolve))
        provider.issuer = `http://127.0.0.1:${(provider.#server.address() as AddressInfo).port}`
        return provider
    }

    close(): Promise<void> {
        this.#server.closeAllConnections()
        return new Promise((resolve) => this.#server.close(() => resolve()))
    }

    /**
     * What the browser does at the authorization URL: the user approves (or declines), and the provider redirects to the
     * callback. Returns the callback URL the provider sends the browser to.
     */
    async authorize(url: string): Promise<URL> {
        const response = await fetch(url, { redirect: 'manual' })
        const location = response.headers.get('location')
        if (response.status !== 302 || location === null)
            throw new Error(`The authorization endpoint answered ${response.status}: ${await response.text()}`)
        return new URL(location)
    }

    /** The ID token for a code: signed with the client secret, which nothing checks, as the token comes straight from here. */
    #idToken(code: IssuedCode): string {
        const now = Math.floor(Date.now() / 1000)
        const claims = {
            iss: this.issuer,
            aud: this.clientId,
            iat: now,
            exp: now + 300,
            ...(code.nonce === null ? {} : { nonce: code.nonce }),
            ...this.user,
            ...this.idTokenClaims,
        }
        const signing = `${base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`
        return `${signing}.${createHmac('sha256', this.clientSecret).update(signing).digest('base64url')}`
    }

    async #handle(request: IncomingMessage, response: ServerResponse): Promise<ServerResponse> {
        const url = new URL(request.url ?? '/', this.issuer)
        if (url.pathname === '/.well-known/openid-configuration') {
            this.discoveries++
            return send(response, 200, {
                issuer: this.discoveryIssuer ?? this.issuer,
                authorization_endpoint: `${this.issuer}/authorize`,
                token_endpoint: `${this.issuer}/token`,
                ...(this.userInfo ? { userinfo_endpoint: `${this.issuer}/userinfo` } : {}),
            })
        }
        if (url.pathname === '/authorize') return this.#authorize(url, response)
        if (url.pathname === '/token' && request.method === 'POST')
            return this.#token(new URLSearchParams(await readBody(request)), request.headers.authorization, response)
        if (url.pathname === '/userinfo') {
            const token = request.headers.authorization?.replace(/^Bearer /, '')
            if (token === undefined || !token.startsWith('access-')) return send(response, 401, { error: 'invalid_token' })
            return send(response, 200, { ...this.user, ...this.userInfoClaims })
        }
        return send(response, 404, { error: 'not_found' })
    }

    #authorize(url: URL, response: ServerResponse): ServerResponse {
        this.authorizeRequests.push(url)
        const query = url.searchParams
        const redirectUri = query.get('redirect_uri')
        if (query.get('client_id') !== this.clientId || redirectUri === null) return send(response, 400, { error: 'invalid_request' })
        const back = new URL(redirectUri)
        const state = query.get('state')
        if (state !== null) back.searchParams.set('state', state)
        if (this.deny) {
            back.searchParams.set('error', 'access_denied')
            back.searchParams.set('error_description', 'The user declined.')
        } else {
            if (query.get('response_type') !== 'code') return send(response, 400, { error: 'unsupported_response_type' })
            const code = `code-${randomBytes(12).toString('hex')}`
            this.#codes.set(code, {
                clientId: this.clientId,
                redirectUri,
                challenge: query.get('code_challenge'),
                method: query.get('code_challenge_method'),
                nonce: query.get('nonce'),
                scope: query.get('scope') ?? '',
                used: false,
            })
            back.searchParams.set('code', code)
        }
        response.writeHead(302, { location: back.href })
        return response.end()
    }

    #token(form: URLSearchParams, authorization: string | undefined, response: ServerResponse): ServerResponse {
        this.tokenRequests.push(form)
        this.tokenAuthorizations.push(authorization ?? null)
        const refuse = (error: string, description: string) => send(response, 400, { error, error_description: description })
        if (form.get('grant_type') !== 'authorization_code') return refuse('unsupported_grant_type', 'Only authorization_code.')
        let client = { id: form.get('client_id'), secret: form.get('client_secret') }
        // A Basic header carries the client ID and secret; one way at a time.
        const basic = /^Basic (.+)$/i.exec(authorization ?? '')
        if (basic !== null) {
            if (client.secret !== null) return refuse('invalid_request', 'The client authenticated in more than one way.')
            const [id = '', secret = ''] = Buffer.from(basic[1]!, 'base64').toString('utf8').split(':')
            client = { id, secret }
        }
        if (client.id !== this.clientId || client.secret !== this.clientSecret) {
            return refuse('invalid_client', 'Client authentication failed.')
        }
        const code = this.#codes.get(form.get('code') ?? '')
        if (code === undefined || code.used) return refuse('invalid_grant', 'The code is unknown or used.')
        code.used = true
        if (form.get('redirect_uri') !== code.redirectUri)
            return refuse('invalid_grant', 'The redirect_uri does not match the authorization request.')
        if (code.challenge !== null) {
            const verifier = form.get('code_verifier') ?? ''
            const computed = createHash('sha256').update(verifier).digest('base64url')
            if (code.method !== 'S256' || computed !== code.challenge) return refuse('invalid_grant', 'PKCE verification failed.')
        }
        const body: Record<string, unknown> = {
            access_token: `access-${randomBytes(8).toString('hex')}`,
            token_type: 'Bearer',
            expires_in: 3600,
            refresh_token: `refresh-${randomBytes(8).toString('hex')}`,
            scope: code.scope,
            id_token: this.#idToken(code),
        }
        if (this.tokenPadding !== null) {
            body.padding = 'x'.repeat(this.tokenPadding.bytes)
            if (this.tokenPadding.chunked) {
                response.writeHead(200, { 'content-type': 'application/json' })
                const text = JSON.stringify(body)
                for (let at = 0; at < text.length; at += 64 * 1024) response.write(text.slice(at, at + 64 * 1024))
                return response.end()
            }
        }
        return send(response, 200, body)
    }
}
