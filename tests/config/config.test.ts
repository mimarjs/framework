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
