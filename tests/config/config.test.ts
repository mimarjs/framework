import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Container } from '../../src/container/index.ts'
import { createEnv } from '../../src/env/index.ts'
import { openScope } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { ConfigRepository, config, defineConfig, isConfigChange, isConfigSection } from '../../src/config/config.ts'
import { frameworkConfig } from '../../src/config/sections.ts'

describe('framework sections', () => {
    test('defaults boot with nothing set', () => {
        const { config: built, problems } = frameworkConfig(createEnv({}))
        assert.deepEqual(problems, [])
        assert.equal(built.app.environment, 'production')
        assert.equal(built.app.debug, false)
        assert.equal(built.server.port, 8000)
        assert.equal(built.server.shutdownTimeout.toString(), 'PT20S')
        assert.equal(built.log.level, 'info')
        assert.equal(built.log.format, 'json')
        assert.equal(built.hash.cost, 'standard')
    })

    test('local defaults are friendlier', () => {
        const { config: built } = frameworkConfig(createEnv({ APP_ENV: 'local' }))
        assert.equal(built.log.level, 'debug')
        assert.equal(built.log.format, 'text')
    })

    test('values are read from the environment', () => {
        const { config: built } = frameworkConfig(
            createEnv({
                APP_NAME: 'Shop',
                SERVER_PORT: '3000',
                LOG_CHANNEL: 'stderr,daily',
                LOG_DAILY_LEVEL: 'warning',
                TRUSTED_PROXIES: '10.0.0.0/8, 127.0.0.1',
            }),
        )
        assert.equal(built.app.name, 'Shop')
        assert.equal(built.server.port, 3000)
        assert.deepEqual(built.log.channels, ['stderr', 'daily'])
        assert.deepEqual(built.log.channelLevels, { daily: 'warning' })
        assert.deepEqual(built.server.trustedProxies, ['10.0.0.0/8', '127.0.0.1'])
    })

    test('unsafe and impossible settings are problems, all of them', () => {
        const { problems } = frameworkConfig(
            createEnv({
                APP_ENV: 'production',
                APP_DEBUG: 'true',
                APP_TIMEZONE: 'Mars/Olympus',
                SERVER_PORT: '70000',
                SERVER_WORKERS: 'many',
                HASH_COST: 'low',
            }),
        )
        assert.deepEqual(
            problems.map((problem) => problem.key),
            ['APP_DEBUG', 'APP_TIMEZONE', 'SERVER_PORT', 'SERVER_WORKERS', 'HASH_COST'],
        )
        assert.equal(
            problems[0]?.message,
            'APP_DEBUG is true while APP_ENV is production, which would show stack traces and configuration to visitors. Set APP_DEBUG=false, or APP_DEBUG_FORCE=true if you really mean it.',
        )
        assert.equal(
            problems[1]?.message,
            'APP_TIMEZONE is "Mars/Olympus", which is not a time zone. Use an IANA name such as UTC or Europe/Paris.',
        )
    })
})

describe('services', () => {
    test('the social login providers are read from the environment, and are not set up without them', () => {
        const { config: empty } = frameworkConfig(createEnv({}))
        assert.deepEqual(empty.services.github, { clientId: null, clientSecret: null, redirect: null })
        assert.deepEqual(empty.services.microsoft, { clientId: null, clientSecret: null, redirect: null, tenant: 'common' })
        assert.deepEqual(empty.services.facebook, { clientId: null, clientSecret: null, redirect: null })
        assert.deepEqual(empty.services.gitlab, { clientId: null, clientSecret: null, redirect: null, host: 'https://gitlab.com' })
        for (const name of ['x', 'linkedin-openid', 'bitbucket', 'slack-openid']) {
            assert.deepEqual(empty.services[name], { clientId: null, clientSecret: null, redirect: null }, name)
        }
        const { config: built } = frameworkConfig(
            createEnv({
                GITHUB_CLIENT_ID: 'github-id',
                GITHUB_CLIENT_SECRET: 'github-secret',
                GOOGLE_CLIENT_ID: 'google-id',
                GOOGLE_REDIRECT_URI: '/login/google/callback',
                MICROSOFT_TENANT: 'organizations',
                FACEBOOK_CLIENT_ID: 'facebook-id',
                LINKEDIN_OPENID_CLIENT_ID: 'linkedin-id',
                GITLAB_HOST: 'https://gitlab.example.com',
            }),
        )
        assert.deepEqual(built.services.github, { clientId: 'github-id', clientSecret: 'github-secret', redirect: null })
        assert.deepEqual(built.services.google, { clientId: 'google-id', clientSecret: null, redirect: '/login/google/callback' })
        assert.equal(built.services.microsoft.tenant, 'organizations')
        assert.equal(built.services.facebook.clientId, 'facebook-id')
        assert.equal(built.services['linkedin-openid']?.clientId, 'linkedin-id')
        assert.equal(built.services.gitlab.host, 'https://gitlab.example.com')
    })
})

describe('session cookie settings', () => {
    const problems = (env: Record<string, string>) =>
        frameworkConfig(createEnv(env)).problems.filter((problem) => problem.key.startsWith('SESSION_'))

    test('a name, path or domain a browser would misread is a problem', () => {
        assert.deepEqual(problems({ SESSION_COOKIE: 'my shop' }), [
            {
                key: 'SESSION_COOKIE',
                message: 'SESSION_COOKIE is "my shop", which is not a cookie name. Use letters, digits and "-", such as my-shop-session.',
            },
        ])
        const path = (value: string) => ({
            key: 'SESSION_PATH',
            message: `SESSION_PATH is ${JSON.stringify(value)}, which is not a cookie path. Use one that starts with "/" and holds printable ASCII characters other than ";", such as /.`,
        })
        for (const value of ['admin', '/; Domain=evil.com', '/a\r\nSet-Cookie: b=1', '/café']) {
            assert.deepEqual(problems({ SESSION_PATH: value }), [path(value)])
        }
        for (const value of ['example.com; SameSite=None', 'bücher.example', 'example.com\t']) {
            assert.deepEqual(problems({ SESSION_DOMAIN: value }), [
                {
                    key: 'SESSION_DOMAIN',
                    message: `SESSION_DOMAIN is ${JSON.stringify(value)}, which is not a cookie domain. Use printable ASCII characters other than ";", and write an internationalized domain in punycode (xn--…).`,
                },
            ])
        }
        assert.deepEqual(problems({ SESSION_COOKIE: 'shop_session', SESSION_PATH: '/shop', SESSION_DOMAIN: '.example.com' }), [])
    })

    test('the __Host- and __Secure- prefixes follow their rules', () => {
        const secure = (prefix: string) => ({
            key: 'SESSION_COOKIE',
            message: `SESSION_COOKIE has the ${prefix} prefix, which browsers accept only on secure cookies. Set SESSION_SECURE_COOKIE=true (and serve the site over https), or rename the cookie.`,
        })
        assert.deepEqual(problems({ SESSION_COOKIE: '__Secure-shop-session' }), [secure('__Secure-')])
        assert.deepEqual(problems({ SESSION_COOKIE: '__host-shop-session' }), [secure('__Host-')])
        assert.deepEqual(
            problems({ SESSION_COOKIE: '__Host-shop-session', SESSION_SECURE_COOKIE: 'true', SESSION_DOMAIN: 'example.com' }),
            [
                {
                    key: 'SESSION_COOKIE',
                    message:
                        'SESSION_COOKIE has the __Host- prefix, which browsers accept only without a domain. Remove SESSION_DOMAIN, or rename the cookie.',
                },
            ],
        )
        assert.deepEqual(problems({ SESSION_COOKIE: '__Host-shop-session', APP_URL: 'https://shop.example', SESSION_PATH: '/shop' }), [
            {
                key: 'SESSION_COOKIE',
                message:
                    'SESSION_COOKIE has the __Host- prefix, which browsers accept only with the path "/". Set SESSION_PATH=/, or rename the cookie.',
            },
        ])
        assert.deepEqual(problems({ SESSION_COOKIE: '__Host-shop-session', APP_URL: 'https://shop.example' }), [])
        assert.deepEqual(
            problems({ SESSION_COOKIE: '__Secure-shop-session', SESSION_SECURE_COOKIE: 'true', SESSION_DOMAIN: 'example.com' }),
            [],
        )
    })
})

describe('defineConfig and config()', () => {
    const services = defineConfig((env) => ({ stripe: { key: env.string('STRIPE_KEY', 'none') } }))
    const unregistered = defineConfig(() => ({ other: true }))
    const change = defineConfig('server', (server) => {
        server.port = 9000
    })

    function application() {
        const { config: framework } = frameworkConfig(createEnv({}))
        change.change(framework.server, createEnv({}))
        const container = new Container()
        container.instance(
            ConfigRepository,
            new ConfigRepository(framework, new Map([[services, services.build(createEnv({ STRIPE_KEY: 'sk' }))]])),
        )
        return { environment: 'testing', clock: systemClock, timeZone: 'UTC', resolve: container.resolve.bind(container), report: () => {} }
    }

    test('both forms are recognisable values', () => {
        assert.equal(isConfigSection(services), true)
        assert.equal(isConfigChange(change), true)
        assert.equal(isConfigSection(change), false)
        assert.ok(Object.isFrozen(services))
    })

    test("config() reads frozen framework sections and the application's own", () => {
        openScope(application(), 'test').run(() => {
            assert.equal(config().server.port, 9000)
            assert.equal(config(services).stripe.key, 'sk')
            assert.throws(() => {
                ;(config().app as { name: string }).name = 'changed'
            }, TypeError)
        })
    })

    test('an unregistered section says how to register it', () => {
        openScope(application(), 'test').run(() => {
            assert.throws(() => config(unregistered), {
                code: 'E_CONFIG_SECTION_NOT_REGISTERED',
                message:
                    "This config section is not registered. Export it from a file in config/, or add it in a provider's config() hook.",
            })
        })
    })

    test('outside a scope, config() says how to open one', () => {
        assert.throws(() => config(), { message: /^config\(\) was called outside an application scope/ })
    })
})
