// reverb:install in a new application folder shaped like the starter: it writes the server's credentials into .env and
// sets BROADCAST_CONNECTION, adds Echo, pusher-js and ws to package.json, configures Echo in resources/js/app.tsx and
// hands it the live props, and creates and mounts routes/channels.ts; the result reads as a working configuration and
// passes tsc and Biome. Then the Vue and Svelte kits' resources/js/app.ts, a second run, a .env with some of the
// variables, and an application whose files read otherwise.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { createTestApp } from 'mimarjs/testing'
import { frameworkConfig } from '../../src/config/index.ts'
import { createEnv, resolveEnvironment } from '../../src/env/index.ts'

const framework = join(import.meta.dirname, '..', '..')

/** A VITE_ line that repeats a variable, as Vite expands it. */
const vite = (name: string) => `VITE_${name}="\${${name}}"`
const roots: string[] = []

after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 10 })
})

const bootstrap = [
    "import { Application } from 'mimarjs'",
    "import web from 'app/routes/web'",
    '',
    `export const app = Application.configure({ basePath: \`\${import.meta.dirname}/..\` })`,
    '    .withRouting((routing) => {',
    "        routing.web(web).health('/up')",
    '    })',
    '    .create()',
    '',
].join('\n')

const page = [
    "// The browser's entry point: Inertia's client, with the pages in resources/js/pages.",
    "import { createInertiaApp } from '@inertiajs/react'",
    "import { createRoot, hydrateRoot } from 'react-dom/client'",
    "import { page, title } from 'app/resources/js/pages.ts'",
    '',
    'void createInertiaApp({',
    '    title,',
    '    resolve: page,',
    '    setup({ el, App, props }) {',
    "        if (el.hasAttribute('data-server-rendered')) hydrateRoot(el, <App {...props} />)",
    '        else createRoot(el).render(<App {...props} />)',
    '    },',
    '})',
    '',
].join('\n')

const env = [
    'APP_NAME=Mimar',
    'APP_ENV=local',
    'APP_KEY=',
    'APP_URL=http://localhost:8000',
    '',
    "# The name in the browser's title bar.",
    vite('APP_NAME'),
    '',
    'MAIL_MAILER=log',
    '',
].join('\n')

const packageJson = `${JSON.stringify(
    {
        name: 'app',
        private: true,
        type: 'module',
        exports: { './bootstrap/*': './bootstrap/*.ts', './routes/*': './routes/*.ts', './*': './app/*.ts' },
        dependencies: { '@inertiajs/react': '^3.11.0', mimarjs: '~0.0.1-alpha.1', react: '^19.3.1', 'react-dom': '^19.3.1' },
        devDependencies: { vite: '^8.4.1' },
    },
    null,
    4,
)}\n`

/** A new application folder with the starter's files reverb:install reads and changes. */
function skeleton(change: Record<string, string | null> = {}): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mimar-install-reverb-')))
    roots.push(root)
    const files: Record<string, string | null> = {
        'package.json': packageJson,
        '.env': env,
        'tsconfig.json': JSON.stringify({
            compilerOptions: {
                target: 'es2024',
                lib: ['es2024', 'esnext.temporal'],
                module: 'nodenext',
                moduleResolution: 'nodenext',
                customConditions: ['mimar-source'],
                strict: true,
                exactOptionalPropertyTypes: true,
                noUncheckedIndexedAccess: true,
                verbatimModuleSyntax: true,
                allowImportingTsExtensions: true,
                noEmit: true,
                skipLibCheck: true,
                types: ['node'],
                typeRoots: [join(framework, 'node_modules', '@types')],
            },
            include: ['bootstrap', 'routes'],
        }),
        // The starter's formatting, with its imports left in the order they are written.
        'biome.json': JSON.stringify({
            formatter: { indentStyle: 'space', indentWidth: 4, lineWidth: 140 },
            javascript: { formatter: { quoteStyle: 'single', semicolons: 'asNeeded', trailingCommas: 'all' } },
            assist: { actions: { source: { organizeImports: 'off' } } },
        }),
        'bootstrap/app.ts': bootstrap,
        'routes/web.ts': "import type { Router } from 'mimarjs/routing'\n\nexport default (_route: Router) => {}\n",
        'resources/js/app.tsx': page,
        ...change,
    }
    for (const [file, text] of Object.entries(files)) {
        if (text === null) continue
        mkdirSync(dirname(join(root, file)), { recursive: true })
        writeFileSync(join(root, file), text)
    }
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(framework, join(root, 'node_modules', 'mimarjs'), 'junction')
    return root
}

async function installReverb(root: string) {
    const instance = await createTestApp(Application.configure({ basePath: root }).create(), { env: { LOG_CHANNEL: 'null' } })
    try {
        return await instance.command('reverb:install')
    } finally {
        await instance.app.close()
    }
}

function read(root: string, file: string): string {
    return readFileSync(join(root, file), 'utf8')
}

describe('reverb:install', () => {
    test('sets up broadcasting through the WebSocket server; the application reads it and it passes tsc and Biome', async () => {
        const root = skeleton()
        const result = await installReverb(root)
        result.assertSuccessful()
        assert.equal(
            result.output,
            [
                'Added REVERB_APP_ID, REVERB_APP_KEY, REVERB_APP_SECRET, REVERB_HOST, REVERB_PORT, REVERB_SCHEME, VITE_REVERB_APP_KEY, VITE_REVERB_HOST, VITE_REVERB_PORT and VITE_REVERB_SCHEME to .env',
                'Set BROADCAST_CONNECTION=reverb in .env',
                'Added @laravel/echo-react, pusher-js and ws to package.json',
                'Configured Echo in resources/js/app.tsx',
                'Handed live props to Echo in resources/js/app.tsx',
                'Created routes/channels.ts',
                'Mounted routes/channels.ts in bootstrap/app.ts',
                'Next: npm install, then npx mimar dev runs the WebSocket server beside the application.',
                '',
            ].join('\n'),
        )

        const written = read(root, '.env')
        assert.ok(written.startsWith(env), 'the variables are added after what was there')
        const added = written.slice(env.length).split('\n')
        assert.deepEqual(added.slice(0, 3), ['', 'BROADCAST_CONNECTION=reverb', ''])
        const [id, key, secret] = added.slice(3, 6).map((line) => line.slice(line.indexOf('=') + 1))
        assert.match(added[3]!, /^REVERB_APP_ID=\d{6}$/)
        assert.match(added[4]!, /^REVERB_APP_KEY=[a-z0-9]{20}$/)
        assert.match(added[5]!, /^REVERB_APP_SECRET=[a-z0-9]{20}$/)
        assert.notEqual(key, secret)
        assert.deepEqual(added.slice(6), [
            'REVERB_HOST="localhost"',
            'REVERB_PORT=8080',
            'REVERB_SCHEME=http',
            '',
            vite('REVERB_APP_KEY'),
            vite('REVERB_HOST'),
            vite('REVERB_PORT'),
            vite('REVERB_SCHEME'),
            '',
        ])

        // The application and the server read one configuration from it.
        const config = frameworkConfig(createEnv(resolveEnvironment({ basePath: root, processEnv: {} }).values)).config
        assert.equal(config.broadcasting.connection, 'reverb')
        const [server] = config.reverb.apps
        assert.deepEqual([server?.id, server?.key, server?.secret], [id, key, secret])
        assert.deepEqual(server?.allowedOrigins, ['localhost'])

        const pkg = JSON.parse(read(root, 'package.json')) as { dependencies: Record<string, string> }
        assert.deepEqual(Object.entries(pkg.dependencies), [
            ['@inertiajs/react', '^3.11.0'],
            ['@laravel/echo-react', '^2.6.3'],
            ['mimarjs', '~0.0.1-alpha.1'],
            ['pusher-js', '^8.6.0'],
            ['react', '^19.3.1'],
            ['react-dom', '^19.3.1'],
            ['ws', '^8.18.0'],
        ])
        assert.ok(read(root, 'package.json').startsWith('{\n    "name": "app",'), 'indented as it was')

        assert.equal(
            read(root, 'resources/js/app.tsx'),
            page
                .replace(
                    "import { page, title } from 'app/resources/js/pages.ts'\n\n",
                    [
                        "import { page, title } from 'app/resources/js/pages.ts'",
                        "import { configureEcho } from '@laravel/echo-react'",
                        "import { echo } from '@inertiajs/react/echo'",
                        '',
                        '// Echo, which brings the broadcasts to the pages: it connects to the WebSocket server the VITE_REVERB_ variables name.',
                        'configureEcho({',
                        "    broadcaster: 'reverb',",
                        '    key: import.meta.env.VITE_REVERB_APP_KEY,',
                        '    wsHost: import.meta.env.VITE_REVERB_HOST,',
                        '    wsPort: import.meta.env.VITE_REVERB_PORT,',
                        '    wssPort: import.meta.env.VITE_REVERB_PORT,',
                        "    forceTLS: import.meta.env.VITE_REVERB_SCHEME === 'https',",
                        "    enabledTransports: ['ws', 'wss'],",
                        '})',
                        '',
                        '',
                    ].join('\n'),
                )
                .replace(
                    'void createInertiaApp({\n',
                    'void createInertiaApp({\n    // Live props reload when an event they listen for is broadcast: Echo hears it.\n    live: echo(),\n',
                ),
        )
        assert.equal(
            read(root, 'bootstrap/app.ts'),
            bootstrap
                .replace("import web from 'app/routes/web'", "import channels from 'app/routes/channels'\nimport web from 'app/routes/web'")
                .replace('routing.web(web)', 'routing.web(web).channels(channels)'),
        )
        assert.match(
            read(root, 'routes/channels.ts'),
            /channel\.private\('users\.\{id\}', \(user, \{ id \}\) => String\(user\.id\) === id\)/,
        )

        const tsc = spawnSync(
            process.execPath,
            [join(framework, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join(root, 'tsconfig.json')],
            { encoding: 'utf8' },
        )
        assert.equal(tsc.status, 0, `tsc found errors in the application:\n${tsc.stdout}${tsc.stderr}`)
        const biome = spawnSync(
            process.execPath,
            [
                join(framework, 'node_modules', '@biomejs', 'biome', 'bin', 'biome'),
                'check',
                `--config-path=${root}`,
                '--error-on-warnings',
                'routes/channels.ts',
                'bootstrap/app.ts',
                'resources/js/app.tsx',
                'package.json',
            ],
            { cwd: root, encoding: 'utf8' },
        )
        assert.equal(biome.status, 0, `Biome found problems:\n${biome.stdout}${biome.stderr}`)

        // A second run finds everything in place.
        const files = ['.env', 'package.json', 'resources/js/app.tsx', 'bootstrap/app.ts', 'routes/channels.ts'].map((file) =>
            read(root, file),
        )
        const again = await installReverb(root)
        again.assertSuccessful()
        assert.equal(again.output, 'Broadcasting through the WebSocket server is set up already.\n')
        assert.deepEqual(
            ['.env', 'package.json', 'resources/js/app.tsx', 'bootstrap/app.ts', 'routes/channels.ts'].map((file) => read(root, file)),
            files,
        )
    })

    for (const [kit, client, library, echoPackage] of [
        ['Vue', '@inertiajs/vue3', 'vue', '@laravel/echo-vue'],
        ['Svelte', '@inertiajs/svelte', 'svelte', '@laravel/echo-svelte'],
    ] as const) {
        test(`configures ${kit}'s Echo and hands it the live props in resources/js/app.ts`, async () => {
            const script = [
                "// The browser's entry point: Inertia's client, with the pages in resources/js/pages.",
                `import { createInertiaApp } from '${client}'`,
                "import { page } from 'app/resources/js/pages.ts'",
                '',
                'void createInertiaApp({',
                '    resolve: page,',
                "    progress: { color: '#71717a' },",
                '})',
                '',
            ].join('\n')
            const root = skeleton({
                'package.json': `${JSON.stringify({ name: 'app', dependencies: { [client]: '^3.11.0', mimarjs: '~0.0.1-alpha.1', [library]: '^5.0.0' } }, null, 4)}\n`,
                'resources/js/app.tsx': null,
                'resources/js/app.ts': script,
            })
            const result = await installReverb(root)
            result.assertSuccessful()
            assert.match(result.output, new RegExp(`\nAdded ${echoPackage.replace('/', '\\/')}, pusher-js and ws to package\\.json\n`))
            assert.match(
                result.output,
                /\nConfigured Echo in resources\/js\/app\.ts\nHanded live props to Echo in resources\/js\/app\.ts\n/,
            )
            const pkg = JSON.parse(read(root, 'package.json')) as { dependencies: Record<string, string> }
            assert.equal(pkg.dependencies[echoPackage], '^2.6.3')
            assert.equal(pkg.dependencies['laravel-echo'], undefined)
            assert.equal(
                read(root, 'resources/js/app.ts'),
                script
                    .replace(
                        "import { page } from 'app/resources/js/pages.ts'\n\n",
                        [
                            "import { page } from 'app/resources/js/pages.ts'",
                            `import { configureEcho } from '${echoPackage}'`,
                            `import { echo } from '${client}/echo'`,
                            '',
                            '// Echo, which brings the broadcasts to the pages: it connects to the WebSocket server the VITE_REVERB_ variables name.',
                            'configureEcho({',
                            "    broadcaster: 'reverb',",
                            '    key: import.meta.env.VITE_REVERB_APP_KEY,',
                            '    wsHost: import.meta.env.VITE_REVERB_HOST,',
                            '    wsPort: import.meta.env.VITE_REVERB_PORT,',
                            '    wssPort: import.meta.env.VITE_REVERB_PORT,',
                            "    forceTLS: import.meta.env.VITE_REVERB_SCHEME === 'https',",
                            "    enabledTransports: ['ws', 'wss'],",
                            '})',
                            '',
                            '',
                        ].join('\n'),
                    )
                    .replace(
                        'void createInertiaApp({\n',
                        'void createInertiaApp({\n    // Live props reload when an event they listen for is broadcast: Echo hears it.\n    live: echo(),\n',
                    ),
            )
            const biome = spawnSync(
                process.execPath,
                [
                    join(framework, 'node_modules', '@biomejs', 'biome', 'bin', 'biome'),
                    'check',
                    `--config-path=${root}`,
                    '--error-on-warnings',
                    'resources/js/app.ts',
                ],
                { cwd: root, encoding: 'utf8' },
            )
            assert.equal(biome.status, 0, `Biome found problems:\n${biome.stdout}${biome.stderr}`)

            const again = await installReverb(root)
            again.assertSuccessful()
            assert.equal(again.output, 'Broadcasting through the WebSocket server is set up already.\n')
        })
    }

    test('keeps the variables .env has, and points BROADCAST_CONNECTION at the server', async () => {
        const root = skeleton({
            '.env': 'APP_NAME=Shop\nBROADCAST_CONNECTION=log\nREVERB_APP_ID=shop\nREVERB_HOST=ws.shop.test\nVITE_REVERB_HOST=ws.shop.test',
            'routes/channels.ts': 'export default () => {}\n',
        })
        const result = await installReverb(root)
        result.assertSuccessful()
        assert.match(
            result.output,
            /^Added REVERB_APP_KEY, REVERB_APP_SECRET, REVERB_PORT, REVERB_SCHEME, VITE_REVERB_APP_KEY, VITE_REVERB_PORT and VITE_REVERB_SCHEME to \.env\n/,
        )
        assert.match(result.output, /\nSet BROADCAST_CONNECTION=reverb in \.env \(it was log\)\n/)
        assert.doesNotMatch(result.output, /Created routes\/channels\.ts/)
        const written = read(root, '.env').split('\n')
        assert.deepEqual(written.slice(0, 6), [
            'APP_NAME=Shop',
            'BROADCAST_CONNECTION=reverb',
            'REVERB_APP_ID=shop',
            'REVERB_HOST=ws.shop.test',
            'VITE_REVERB_HOST=ws.shop.test',
            '',
        ])
        assert.match(written[6]!, /^REVERB_APP_KEY=[a-z0-9]{20}$/)
        assert.deepEqual(written.slice(8), [
            'REVERB_PORT=8080',
            'REVERB_SCHEME=http',
            '',
            vite('REVERB_APP_KEY'),
            vite('REVERB_PORT'),
            vite('REVERB_SCHEME'),
            '',
        ])
        assert.equal(read(root, 'routes/channels.ts'), 'export default () => {}\n', 'kept')
    })

    test('prints the lines to add where the files read otherwise, and plain Echo without React', async () => {
        const root = skeleton({
            '.env': null,
            'resources/js/app.tsx': null,
            'bootstrap/app.ts': bootstrap.replace('routing.web(web)', 'routing.web(pages)'),
            'package.json': `${JSON.stringify({ name: 'app', dependencies: { mimarjs: '~0.0.1-alpha.1' } }, null, 2)}\n`,
        })
        const result = await installReverb(root)
        result.assertSuccessful()
        const output = result.output
        assert.match(
            output,
            /^There is no \.env file\. Add these lines to the one you create:\n\n {4}BROADCAST_CONNECTION=reverb\n\n {4}REVERB_APP_ID=\d{6}\n/,
        )
        assert.match(output, /\nAdded laravel-echo, pusher-js and ws to package\.json\n/)
        assert.match(
            output,
            /\nConfigure Echo where the page script starts:\n\n {4}import Echo from 'laravel-echo'\n {4}import Pusher from 'pusher-js'\n\n {4}window\.Pusher = Pusher\n {4}window\.Echo = new Echo\(\{\n {8}broadcaster: 'reverb',\n/,
        )
        assert.match(
            output,
            /\nCreated routes\/channels\.ts\nMount routes\/channels\.ts in bootstrap\/app\.ts:\n\n {4}import channels from 'app\/routes\/channels'\n {4}routing\.web\(web\)\.channels\(channels\)\n\n/,
        )
        assert.equal(existsSync(join(root, '.env')), false)
        assert.equal(existsSync(join(root, 'resources/js/app.tsx')), false)
        assert.ok(read(root, 'package.json').startsWith('{\n  "name": "app",'), 'indented as it was')
        assert.equal(read(root, 'bootstrap/app.ts'), bootstrap.replace('routing.web(web)', 'routing.web(pages)'))
    })

    test('hands the live props to Echo configured before, and prints the option where createInertiaApp() reads otherwise', async () => {
        const configured = page.replace(
            "import { page, title } from 'app/resources/js/pages.ts'\n",
            "import { page, title } from 'app/resources/js/pages.ts'\nimport { configureEcho } from '@laravel/echo-react'\n\nconfigureEcho({ broadcaster: 'reverb' })\n",
        )
        const root = skeleton({ 'resources/js/app.tsx': configured })
        const result = await installReverb(root)
        result.assertSuccessful()
        assert.doesNotMatch(result.output, /Configured Echo/)
        assert.match(result.output, /\nHanded live props to Echo in resources\/js\/app\.tsx\n/)
        assert.equal(
            read(root, 'resources/js/app.tsx'),
            configured
                .replace("from '@laravel/echo-react'\n", "from '@laravel/echo-react'\nimport { echo } from '@inertiajs/react/echo'\n")
                .replace(
                    'createInertiaApp({\n',
                    'createInertiaApp({\n    // Live props reload when an event they listen for is broadcast: Echo hears it.\n    live: echo(),\n',
                ),
        )

        const inline = skeleton({
            'resources/js/app.tsx': "import { createInertiaApp } from '@inertiajs/react'\n\ncreateInertiaApp({ resolve })\n",
        })
        const printed = await installReverb(inline)
        printed.assertSuccessful()
        assert.match(
            printed.output,
            /\nHand live props to Echo in createInertiaApp\(\):\n\n {4}import \{ echo \} from '@inertiajs\/react\/echo'\n\n {4}createInertiaApp\(\{\n {8}\/\/ Live props reload when an event they listen for is broadcast: Echo hears it\.\n {8}live: echo\(\),\n {8}\/\/ …\n {4}\}\)\n\n/,
        )
        assert.doesNotMatch(read(inline, 'resources/js/app.tsx'), /live:/)
    })
})
