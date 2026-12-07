// `mimar optimize` and `mimar optimize:clear`: the manifest of what discovery finds, which a production boot reads
// instead of walking the folders and which registers the same application; the commands providers add with
// `app.optimizes()`; `--except`; and the Cache section of `mimar about`.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application, defineProvider } from 'mimarjs'
import { CacheManager } from 'mimarjs/cache'
import { defineCommand } from 'mimarjs/console'
import { generateKey } from 'mimarjs/crypt'
import { createTestApp, type TestApplication } from 'mimarjs/testing'

const framework = join(import.meta.dirname, '..', '..')
const roots: string[] = []
const apps: TestApplication[] = []

after(async () => {
    for (const instance of apps) await instance.app.close()
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function write(root: string, file: string, text: string): void {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
}

/** An application folder whose files can import mimarjs and each other, as a new application's can. */
function skeleton(): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-optimize-'))
    roots.push(root)
    write(
        root,
        'package.json',
        JSON.stringify({
            name: 'app',
            private: true,
            type: 'module',
            exports: { './bootstrap/*': './bootstrap/*.ts', './*': './app/*.ts' },
        }),
    )
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    write(
        root,
        'config/billing.ts',
        "import { defineConfig } from 'mimarjs'\n\nexport const billing = defineConfig(() => ({ gateway: 'stripe' }))\n",
    )
    write(
        root,
        'config/app.ts',
        "import { defineConfig } from 'mimarjs'\n\nexport default defineConfig('app', (app) => {\n    app.name = 'Shop'\n})\n",
    )
    write(
        root,
        'app/console/schedule.ts',
        "import { defineSchedule } from 'mimarjs/schedule'\n\nexport const schedule = defineSchedule((schedule) => {\n    schedule.call('tidy', () => {}).daily()\n})\n",
    )
    write(root, 'app/jobs/support.ts', 'export const retries = 3\n')
    return root
}

const icons = { cached: 0, cleared: 0, fail: false }

const iconsProvider = defineProvider({
    name: 'icons',
    register(app) {
        app.add(
            defineCommand({
                name: 'icons:cache',
                description: 'Cache the icons.',
                run({ io }) {
                    if (icons.fail) {
                        io.error('The icon folder is missing.')
                        return 1
                    }
                    icons.cached++
                },
            }),
            defineCommand({
                name: 'icons:clear',
                description: 'Clear the icons.',
                run() {
                    icons.cleared++
                },
            }),
        )
        app.optimizes({ optimize: 'icons:cache', clear: 'icons:clear' })
    },
})

async function boot(root: string, env: Record<string, string> = {}): Promise<TestApplication> {
    const instance = await createTestApp(Application.configure({ basePath: root }).withProviders([iconsProvider]).create(), {
        env: { LOG_CHANNEL: 'null', CACHE_STORE: 'memory', ...env },
    })
    apps.push(instance)
    return instance
}

const production = { APP_ENV: 'production', APP_DEBUG: 'false', HASH_COST: 'standard' }

/** An application made of one of each kind of file discovery collects, written by the generators. */
async function generated(): Promise<string> {
    const root = skeleton()
    const instance = await boot(root)
    for (const line of [
        'make:command SendEmails',
        'make:event OrderPlaced',
        'make:listener SendReceipt --event=order-placed',
        'make:job PublishPost',
        'make:workflow OnboardUser',
        'make:mail OrderShipped',
        'make:notification InvoicePaid',
        'make:feature NewDashboard',
        'make:model BlogPost',
        'make:seeder UserSeeder',
    ]) {
        ;(await instance.command(line)).assertSuccessful()
    }
    return root
}

/** What an application registered, as `mimar about --json` lists it, without the lines that describe the boot. */
async function registries(instance: TestApplication): Promise<Record<string, unknown>> {
    const about = JSON.parse((await instance.command('about --json')).output) as Record<string, unknown>
    delete about.cache
    return {
        about,
        discovered: instance.app.discovered,
        config: instance.app.configFiles,
        configured: { app: instance.app.config.app.name, billing: (instance.app.config as unknown as Record<string, unknown>).billing },
        commands: instance.app.console
            .all()
            .map((command) => command.name)
            .sort(),
    }
}

describe('mimar optimize', () => {
    test('a production boot reads the manifest and registers the same application as a boot that walks the folders', async () => {
        const root = await generated()
        const walked = await boot(root, production)
        assert.equal(walked.app.optimized, false)

        const result = await walked.command('optimize')
        result.assertSuccessful()
        result.assertOutputContains('discovery: 14 files in bootstrap/cache/manifest.ts')
        const manifest = readFileSync(join(root, 'bootstrap/cache/manifest.ts'), 'utf8')
        assert.match(
            manifest,
            /"app\/jobs": \[\n {12}\["app\/jobs\/publish-post\.ts", \(\) => import\("\.\.\/\.\.\/app\/jobs\/publish-post\.ts"\)\],\n {12}\["app\/jobs\/support\.ts", [^\n]+\n {8}\],/,
        )
        assert.match(manifest, /"app\/console\/schedule\.ts": \[\n {12}\["app\/console\/schedule\.ts", /)
        assert.match(manifest, /"app\/models": \[\n {12}\["app\/models\/blog-post\.ts", [^\n]+\n {8}\],/)
        assert.doesNotMatch(manifest, /database\/migrations/)

        const cached = await boot(root, production)
        assert.equal(cached.app.optimized, true)
        const fromManifest = await registries(cached)
        assert.deepEqual(fromManifest, await registries(walked))
        assert.ok((fromManifest.discovered as unknown[]).length >= 10)
        assert.equal((fromManifest.configured as { app: string }).app, 'Shop')
    })

    test('only a production boot reads it', async () => {
        const root = await generated()
        ;(await (await boot(root)).command('optimize')).assertSuccessful()
        assert.equal((await boot(root)).app.optimized, false)
        assert.equal((await boot(root, { APP_ENV: 'local' })).app.optimized, false)
        assert.equal((await boot(root, production)).app.optimized, true)
    })

    test('a file added since is found only once optimize runs again; a file deleted since stops the boot with what to do', async () => {
        const root = await generated()
        ;(await (await boot(root)).command('optimize')).assertSuccessful()
        write(
            root,
            'app/jobs/send-invoice.ts',
            "import { defineJob } from 'mimarjs/queue'\n\nexport const SendInvoice = defineJob({ name: 'send-invoice', handle() {} })\n",
        )
        const jobs = (instance: TestApplication) =>
            instance.app.discovered.filter((item) => item.kind === 'job' && !item.name.includes(':')).map((item) => item.name)
        assert.deepEqual(jobs(await boot(root, production)), ['publish-post'])
        assert.deepEqual(jobs(await boot(root)), ['publish-post', 'send-invoice'])
        ;(await (await boot(root)).command('optimize')).assertSuccessful()
        assert.deepEqual(jobs(await boot(root, production)), ['publish-post', 'send-invoice'])

        // A deleted file, in a new process: the boot stops and says what to do; `mimar optimize` still runs, warning about
        // the file, and writes a manifest that boots.
        rmSync(join(root, 'app/jobs/send-invoice.ts'))
        write(
            root,
            'main.ts',
            "import { Application } from 'mimarjs'\n\nawait Application.configure({ basePath: import.meta.dirname }).create().run()\n",
        )
        const env = { ...process.env, ...production, APP_KEY: generateKey(), LOG_CHANNEL: 'null' }
        const cli = (command: string) =>
            spawnSync(process.execPath, ['--conditions=mimar-source', 'main.ts', command], { cwd: root, encoding: 'utf8', env })
        const stopped = cli('route:list')
        assert.equal(stopped.status, 1)
        assert.match(
            stopped.stderr,
            /A file in app\/jobs\/ could not be loaded: app\/jobs\/send-invoice\.ts, listed in bootstrap\/cache\/manifest\.ts, could not be imported: .+ Run `mimar optimize` again after adding, moving or deleting a file\./,
        )
        const optimized = cli('optimize')
        assert.equal(optimized.status, 0, optimized.stderr)
        assert.match(optimized.stderr, /Warning: A file in app\/jobs\/ could not be loaded: app\/jobs\/send-invoice\.ts, listed in/)
        assert.match(optimized.stdout, /discovery: 14 files in bootstrap\/cache\/manifest\.ts/)
        const listed = cli('route:list')
        assert.equal(listed.status, 0, listed.stderr)
    })

    test('a manifest of another format, or one that does not load, stops a production boot with what to do', async () => {
        const root = skeleton()
        write(root, 'bootstrap/cache/manifest.ts', 'export default { version: 0, folders: {} }\n')
        await assert.rejects(
            boot(root, production),
            /bootstrap\/cache\/manifest\.ts was written by another version of Mimar\. Run `mimar optimize` again/,
        )
        write(root, 'bootstrap/cache/manifest.ts', 'export default {\n')
        await assert.rejects(
            boot(root, production),
            /bootstrap\/cache\/manifest\.ts could not be loaded: .+ Run `mimar optimize` again, or `mimar optimize:clear` to remove it\./,
        )
        assert.equal((await boot(root)).app.optimized, false)
    })

    test('runs the commands providers add with app.optimizes(), and --except skips tasks by key or command', async () => {
        const root = skeleton()
        const instance = await boot(root)
        icons.cached = 0
        ;(await instance.command('optimize')).assertSuccessful().assertOutputContains('icons: icons:cache')
        assert.equal(icons.cached, 1)
        rmSync(join(root, 'bootstrap/cache/manifest.ts'))
        const skipped = await instance.command('optimize --except=icons')
        skipped.assertSuccessful()
        assert.doesNotMatch(skipped.output, /icons/)
        assert.equal(icons.cached, 1)
        ;(await instance.command('optimize --except=discovery,icons:cache')).assertSuccessful()
        assert.equal(existsSync(join(root, 'bootstrap/cache/manifest.ts')), true)
        assert.equal(icons.cached, 1)

        icons.fail = true
        try {
            const failed = await instance.command('optimize')
            failed.assertExitCode(1)
            failed.assertOutputContains('discovery: ')
            failed.assertErrorOutputContains('icons: icons:cache exited with 1:\nERROR The icon folder is missing.')
        } finally {
            icons.fail = false
        }
    })

    test('a provider without a command for either is refused', async () => {
        const bare = defineProvider({ name: 'bare', register: (app) => app.optimizes({}) })
        await assert.rejects(
            createTestApp(Application.configure({ basePath: skeleton() }).withProviders([bare]).create(), { env: { LOG_CHANNEL: 'null' } }),
            /app\.optimizes\(\) needs a command to run on optimize, on optimize:clear, or both/,
        )
    })
})

describe('mimar optimize:clear', () => {
    test('removes the manifest, clears the default cache store and runs the clear commands of providers', async () => {
        const root = skeleton()
        const instance = await boot(root)
        ;(await instance.command('optimize')).assertSuccessful()
        await instance.app.resolve(CacheManager).store('memory').forever('rates', 3)
        icons.cleared = 0
        const result = await instance.command('optimize:clear')
        result.assertSuccessful()
        result.assertOutputContains('discovery: removed bootstrap/cache/manifest.ts')
        result.assertOutputContains('cache: cache:clear')
        result.assertOutputContains('icons: icons:clear')
        assert.equal(existsSync(join(root, 'bootstrap/cache/manifest.ts')), false)
        assert.equal(await instance.app.resolve(CacheManager).store('memory').get('rates'), null)
        assert.equal(icons.cleared, 1)

        await instance.app.resolve(CacheManager).store('memory').forever('rates', 3)
        const again = await instance.command('optimize:clear --except=cache')
        again.assertSuccessful().assertOutputContains('discovery: there was no bootstrap/cache/manifest.ts')
        assert.equal(await instance.app.resolve(CacheManager).store('memory').get('rates'), 3)
    })
})

describe('mimar about', () => {
    test('says whether discovery is cached, and whether this boot read the manifest', async () => {
        const root = skeleton()
        const cache = async (instance: TestApplication) => JSON.parse((await instance.command('about --json --only=cache')).output).cache
        const local = await boot(root)
        assert.deepEqual(await cache(local), { discovery: 'not cached' })
        ;(await local.command('optimize')).assertSuccessful()
        assert.deepEqual(await cache(local), { discovery: 'cached, read only when APP_ENV=production' })
        assert.deepEqual(await cache(await boot(root, production)), { discovery: 'cached' })
    })
})
