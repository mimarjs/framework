// `mimar about`: every section in its JSON and its text form, `--only`, the sections providers add with
// `app.about()`, and the provider each binding came from.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { defineProvider } from 'mimarjs'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { setup } from '../fixtures/app/bootstrap.ts'

class Billing {}
class Gateway {}

const billing = defineProvider({
    name: 'billing',
    register(app) {
        app.singleton(Billing, () => new Billing())
        app.bind(Gateway, () => new Gateway())
        app.about('Billing', () => ({ Gateway: 'stripe', Retries: 3, Sandbox: true }))
        app.about('Environment', { Region: 'eu-west-1' })
    },
})

const broken = defineProvider({
    name: 'broken',
    register(app) {
        app.about('Reports', async () => {
            throw new Error('the reports service is down')
        })
    },
})

const env = {
    LOG_CHANNEL: 'null',
    APP_NAME: 'Shop',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: ':memory:',
    CACHE_STORE: 'file',
    QUEUE_CONNECTION: 'database',
    MAIL_MAILER: 'log',
    SESSION_DRIVER: 'file',
    BROADCAST_CONNECTION: 'log',
    FILESYSTEM_DISK: 'local',
}

async function within(work: (app: TestApplication) => Promise<void>, providers = [billing]) {
    const app = await createTestApp(setup.withProviders(providers).create(), { env })
    try {
        await work(app)
    } finally {
        await app.app.close()
    }
}

const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version
const typescript = (
    JSON.parse(readFileSync(new URL('../../node_modules/typescript/package.json', import.meta.url), 'utf8')) as { version: string }
).version

describe('about', () => {
    test('--json describes the environment, the drivers, the providers, the services, the config files and what was discovered', async () => {
        await within(async (app) => {
            const result = await app.command('about --json')
            result.assertSuccessful()
            const about = JSON.parse(result.output) as Record<string, unknown>
            assert.deepEqual(Object.keys(about), [
                'environment',
                'cache',
                'drivers',
                'billing',
                'providers',
                'services',
                'config',
                'discovered',
                'routes',
                'commands',
                'problems',
            ])
            assert.deepEqual(about.environment, {
                applicationName: 'Shop',
                mimar: version,
                node: process.version,
                typescript,
                environment: 'testing',
                debug: false,
                url: 'http://localhost:8000',
                maintenance: false,
                timeZone: 'UTC',
                locale: 'en',
                tracing: false,
                region: 'eu-west-1',
            })
            assert.deepEqual(about.cache, { discovery: 'not cached' })
            assert.deepEqual(about.drivers, {
                broadcasting: 'log',
                cache: 'file',
                database: 'sqlite',
                features: 'memory',
                logs: ['null'],
                mail: 'log',
                queue: 'database',
                session: 'file',
                storage: 'local',
                workflows: 'memory',
            })
            assert.deepEqual(about.billing, { gateway: 'stripe', retries: 3, sandbox: true })
            assert.deepEqual(about.providers, ['billing'])
            assert.deepEqual(about.services, [
                { name: 'Billing', lifetime: 'singleton', provider: 'billing', built: false },
                { name: 'Gateway', lifetime: 'bind', provider: 'billing', built: false },
                { name: 'QueryLog', lifetime: 'instance', provider: null, built: true }, // bound by the test harness
            ])
            assert.deepEqual(about.config, ['config/server.ts', 'config/services.ts'])
            const discovered = about.discovered as Record<string, { name: string; source: string }[]>
            assert.deepEqual(Object.keys(discovered), [
                'models',
                'jobs',
                'events',
                'listeners',
                'commands',
                'workflows',
                'features',
                'migrations',
                'mail',
                'notifications',
                'schedule',
                'ticks',
                'factories',
                'seeders',
            ])
            assert.deepEqual(discovered.commands, [{ name: 'greet', source: 'app/console/commands/greet.ts greet' }])
            assert.deepEqual(discovered.models, [])
            assert.equal(about.routes, 1)
            assert.ok((about.commands as number) > 50)
            assert.deepEqual(about.problems, [])
        })
    })

    test('the text form shows each section as a table', async () => {
        await within(async (app) => {
            const result = await app.command('about')
            result.assertSuccessful()
            for (const text of ['Environment', 'Application name', 'Shop', 'Drivers', 'Billing', 'stripe', 'Region', 'eu-west-1']) {
                result.assertOutputContains(text)
            }
            assert.match(result.output, /Billing\s+│?\s*singleton\s+│?\s*billing\s+│?\s*no/)
            assert.match(result.output, /commands\s+│?\s*1\s+│?\s*greet/)
            assert.match(result.output, /config\/services\.ts/)
        })
    })

    test('--only keeps the sections it names, by any spelling of their names', async () => {
        await within(async (app) => {
            const only = JSON.parse((await app.command('about --json --only=Environment,billing,routes')).output) as object
            assert.deepEqual(Object.keys(only), ['environment', 'billing', 'routes'])
            const drivers = await app.command('about --only=drivers')
            drivers.assertOutputContains('Drivers')
            assert.doesNotMatch(drivers.output, /Environment|Provider/)
            const unknown = await app.command('about --only=drivers,weather')
            unknown.assertExitCode(1)
            unknown.assertErrorOutputContains(
                'About has no section "weather". Its sections are: environment, cache, drivers, billing, providers',
            )
        })
    })

    test("a provider's section that fails is reported among the problems, and the rest is shown", async () => {
        await within(
            async (app) => {
                const about = JSON.parse((await app.command('about --json')).output) as { problems: string[]; reports?: unknown }
                assert.deepEqual(about.problems, ['The "Reports" section of about failed: the reports service is down'])
                assert.equal(about.reports, undefined)
            },
            [billing, broken],
        )
    })

    test("a provider's section may not take the name of one of about's lists", async () => {
        const taken = defineProvider({ name: 'taken', register: (app) => app.about('Services', { count: 1 }) })
        await assert.rejects(
            createTestApp(setup.withProviders([taken]).create(), { env }),
            /The "taken" provider failed in register\(\): app\.about\(\) needs a section name of its own, not one of "providers"/,
        )
    })
})
