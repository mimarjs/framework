// An application that signs users in with social login, as the guide sets it up: a redirect route and a callback
// route for every provider, the local identity provider registered as `idp` (OpenID Connect) and `plain` (OAuth 2.0
// with its own user function), and the built-in providers set up from variables.
import assert from 'node:assert/strict'
import { defineProvider, MimarError } from 'mimarjs'
import { json, type HttpRequest } from 'mimarjs/http'
import { http } from 'mimarjs/http-client'
import { type SocialiteDriver, socialite } from 'mimarjs/socialite'
import { createTestApp, TestApplication, type TestResponse } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'
import type { IdentityProvider } from '../fixtures/identity-provider.ts'

export async function redirectTo(request: HttpRequest<{ provider: string }>) {
    return socialite.driver(request.param('provider')).redirect()
}

/** Answers with the user, or with the error's code and message, so a test can read both. */
async function answer(driver: SocialiteDriver) {
    try {
        const user = await driver.user()
        return json({ user, token: user.token, refreshToken: user.refreshToken, verifiedEmail: user.verifiedEmail() })
    } catch (error) {
        if (error instanceof MimarError) return json({ code: error.code, message: error.message }, error.status ?? 500)
        throw error
    }
}

export async function callback(request: HttpRequest<{ provider: string }>) {
    return answer(socialite.driver(request.param('provider')))
}

export async function plainCallback() {
    return answer(socialite.driver('plain'))
}

export async function apiRedirectTo(request: HttpRequest<{ provider: string }>) {
    return socialite.driver(request.param('provider')).redirect()
}

/** Where the identity provider is and the client it knows. */
export type IdentityProviderClient = Pick<IdentityProvider, 'issuer' | 'clientId' | 'clientSecret'>

/** For tests of the built-in providers, which fake their HTTP: no identity provider runs. */
export const noIdentityProvider: IdentityProviderClient = { issuer: 'https://idp.invalid', clientId: 'client-1', clientSecret: 'secret-1' }

export interface SocialApp {
    readonly instance: TestApplication
    /** A new browser on the same application: its own cookies. */
    browser(): TestApplication
}

/** The application, with the identity provider at `issuer`. */
export async function socialApp(provider: IdentityProviderClient, env: Record<string, string> = {}): Promise<SocialApp> {
    const identity = defineProvider({
        name: 'identity',
        config(config, values) {
            config.services.idp = {
                clientId: values.string('IDP_CLIENT_ID') ?? null,
                clientSecret: values.string('IDP_CLIENT_SECRET') ?? null,
                redirect: null,
            }
            config.services.basic = { clientId: provider.clientId, clientSecret: provider.clientSecret, redirect: null }
            config.services.legacy = { clientId: provider.clientId, clientSecret: provider.clientSecret, redirect: null }
            config.services.plain = { clientId: provider.clientId, clientSecret: provider.clientSecret, redirect: '/login/plain/back' }
        },
        register(app) {
            app.socialite().extend('idp', () => socialite.oidc({ issuer: provider.issuer, label: 'The identity provider' }))
            // A factory that returns something else than a provider.
            app.socialite().extend('broken', () => ({ authorizeUrl: 'https://example.com' }) as never)
            // OAuth 2.0 without PKCE, as for a provider that refuses it.
            app.socialite().extend('legacy', () =>
                socialite.oauth2({
                    authorizeUrl: `${provider.issuer}/authorize`,
                    tokenUrl: `${provider.issuer}/token`,
                    pkce: false,
                    user: async (token) => {
                        const response = await http.withToken(token).get(`${provider.issuer}/userinfo`)
                        const claims = await response.json<Record<string, string>>()
                        return { id: claims.sub!, nickname: claims.preferred_username, email: claims.email, emailVerified: false }
                    },
                }),
            )
            // OAuth 2.0 whose token endpoint takes the client in a Basic header.
            app.socialite().extend('basic', () =>
                socialite.oauth2({
                    authorizeUrl: `${provider.issuer}/authorize`,
                    tokenUrl: `${provider.issuer}/token`,
                    basicAuth: true,
                    user: async (token) => {
                        const response = await http.withToken(token).get(`${provider.issuer}/userinfo`)
                        const claims = await response.json<Record<string, string>>()
                        return { id: claims.sub!, nickname: claims.preferred_username, email: claims.email, emailVerified: false }
                    },
                }),
            )
            app.socialite().extend('plain', () =>
                socialite.oauth2({
                    authorizeUrl: `${provider.issuer}/authorize?tenant=one`,
                    tokenUrl: `${provider.issuer}/token`,
                    scopes: ['profile'],
                    user: async (token) => {
                        const response = await http.withToken(token).get(`${provider.issuer}/userinfo`)
                        const claims = await response.json<Record<string, string>>()
                        return { id: claims.sub!, nickname: claims.preferred_username, email: claims.email, emailVerified: false }
                    },
                }),
            )
        },
    })
    const application = setup
        .withProviders([identity])
        .withRouting((routing) => {
            routing.web((route) => {
                route.get('/auth/{provider}/redirect', redirectTo)
                route.get('/auth/{provider}/callback', callback)
                route.get('/login/plain/back', plainCallback)
                route.get('/with/{provider}', (request: HttpRequest<{ provider: string }>) => {
                    const scopes = request.url.searchParams.getAll('scope')
                    let driver = socialite.driver(request.param('provider'))
                    if (scopes.length > 0) driver = driver.scopes(scopes)
                    if (request.url.searchParams.has('only')) driver = driver.setScopes(request.url.searchParams.getAll('only'))
                    if (request.url.searchParams.has('prompt')) driver = driver.with({ prompt: request.url.searchParams.get('prompt')! })
                    if (request.url.searchParams.has('to')) driver = driver.redirectUrl(request.url.searchParams.get('to')!)
                    return driver.redirect()
                })
                route.get('/stateless/{provider}/redirect', (request: HttpRequest<{ provider: string }>) =>
                    socialite.driver(request.param('provider')).stateless().redirect(),
                )
                route.get('/stateless/{provider}/callback', async (request: HttpRequest<{ provider: string }>) => {
                    const user = await socialite.driver(request.param('provider')).stateless().user()
                    return json({ user })
                })
            })
            routing.api((route) => {
                route.get('/auth/{provider}/redirect', apiRedirectTo)
                route.get('/stateless/{provider}/redirect', (request: HttpRequest<{ provider: string }>) =>
                    socialite.driver(request.param('provider')).stateless().redirect(),
                )
            })
        })
        .create()
    const instance = await createTestApp(application, {
        env: {
            LOG_CHANNEL: 'null',
            APP_URL: 'http://localhost',
            IDP_CLIENT_ID: provider.clientId,
            IDP_CLIENT_SECRET: provider.clientSecret,
            ...env,
        },
    })
    return { instance, browser: () => new TestApplication(instance.app, instance.clock) }
}

/** Where a redirect goes, as a URL. */
export function location(response: TestResponse): URL {
    const target = response.headers.get('location')
    assert.ok(typeof target === 'string', `a redirect, got ${response.status}: ${response.text}`)
    return new URL(target)
}

/** The path and query of a callback URL, for the test client. */
export const pathOf = (url: URL): string => `${url.pathname}${url.search}`
