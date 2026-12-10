// Tests of the repository checks themselves: each check must fail on the defect it exists to catch, with a message
// that names the fix.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { compareSnapshot, updateSnapshot } from './api-snapshot.ts'
import { auditedPackages } from './audit.ts'
import { checkApiDocs, documentedNames, exportedNames } from './check-api-docs.ts'
import { checkDocs, extractSamples, isBrowserCode } from './check-docs.ts'
import { checkExports } from './check-exports.ts'
import { checkLayers, findImports } from './check-layers.ts'
import { checkKitServers, checkStarterKit } from './check-starter-kits.ts'
import { exportsMap, makeRepository } from './fixture.ts'
import { withoutComments } from './lib.ts'

describe('check-layers', () => {
    test('a valid repository has no problems', () => {
        const root = makeRepository({
            'src/config/config.ts': "import { MimarError } from '../errors/index.ts'\nexport const read = () => MimarError\n",
            'src/testing/harness.ts': "import '../foundation/index.ts'\n",
        })
        assert.deepEqual(checkLayers(root), [])
    })

    test('importing a higher layer fails', () => {
        const root = makeRepository({ 'src/config/config.ts': "import { x } from '../http/index.ts'\n" })
        const [problem] = checkLayers(root)
        assert.match(problem!, /src\/config\/config\.ts:1: `config` \(layer 1 core\) must not import `http` \(layer 4 http\)/)
    })

    test('a same-layer import needs to be listed', () => {
        const root = makeRepository({ 'src/config/config.ts': "import { x } from '../scope/index.ts'\n" })
        assert.match(checkLayers(root)[0]!, /from the same layer \(1 core\)\. List the pair under sameLayer/)
    })

    test('a deep import into another module fails', () => {
        const root = makeRepository({ 'src/http/kernel.ts': "import { x } from '../errors/errors.ts'\n" })
        assert.match(checkLayers(root)[0]!, /import `errors` through its index\.ts, not `errors\/errors\.ts`/)
    })

    test('a forbidden pair fails whatever the layers', () => {
        const root = makeRepository({ 'src/validation/rules.ts': "import { db } from '../db/index.ts'\n" })
        assert.match(checkLayers(root)[0]!, /`validation` must not import `db`: database rules are contributed by model/)
    })

    test('only the listed modules import foundation', () => {
        const root = makeRepository({ 'src/http/kernel.ts': "import '../foundation/index.ts'\n" })
        assert.match(checkLayers(root)[0]!, /nothing imports `foundation` except testing/)
    })

    test('layer 0 imports Node built-ins only, and packages must be dependencies', () => {
        const root = makeRepository(
            {
                'src/support/types.ts': "import x from 'busboy'\n",
                'src/http/body.ts': "import x from 'busboy'\nimport y from 'left-pad'\nimport { z } from 'mimarjs/http'\n",
            },
            { dependencies: { busboy: '1.6.0' } },
        )
        const problems = checkLayers(root)
        assert.equal(problems.length, 3)
        assert.match(problems[0]!, /http\/body\.ts:2: `left-pad` is not a dependency of the framework/)
        assert.match(problems[1]!, /http\/body\.ts:3: framework code imports other modules by relative path/)
        assert.match(problems[2]!, /support\/types\.ts:1: layer 0 \(support\) imports Node built-ins only/)
    })

    test('an index.ts holds only re-exports', () => {
        const root = makeRepository({
            'src/db/index.ts': "export { db } from './db.ts'\nexport type { Query } from './query.ts'\nexport const helper = 1\n",
        })
        assert.match(checkLayers(root)[0]!, /an index\.ts holds only re-exports\. Move `export const helper = 1`/)
    })

    test('a browser-safe module imports other modules with import type only', () => {
        const root = makeRepository({
            'src/client/routes.ts': [
                "import type { Handler } from '../http/index.ts'",
                "import type * as http from '../http/index.ts'",
                "export type { Method } from '../http/index.ts'",
                "import { build } from './build.ts'",
                "import { type Request } from '../http/index.ts'",
                "export { json } from '../http/index.ts'",
                "import 'busboy'",
                "const later = () => import('../errors/index.ts')",
                '// import { not } from "../db/index.ts"',
                'export const message = \'import x from "../db/index.ts"\'',
                '',
            ].join('\n'),
            'src/client/build.ts': 'export const build = 1\n',
        })
        const problems = checkLayers(root).filter((problem) => problem.includes('runs in the browser'))
        assert.deepEqual(
            problems.map((problem) => problem.split(':').slice(0, 2).join(':')),
            ['src/client/routes.ts:5', 'src/client/routes.ts:6', 'src/client/routes.ts:7', 'src/client/routes.ts:8'],
        )
        assert.match(problems[0]!, /`client` runs in the browser, so it imports `\.\.\/http\/index\.ts` with `import type` only/)
    })

    test('a test in src/ is a problem: tests live in tests/', () => {
        const root = makeRepository({ 'src/db/pool.test.ts': "import { test } from 'node:test'\n" })
        assert.deepEqual(checkLayers(root), [
            'src/db/pool.test.ts: tests live in tests/, not src/. Move it to tests/db/pool.test.ts; src/ holds only what the package ships.',
        ])
    })

    test('module-level mutable state fails outside the allowed file', () => {
        const root = makeRepository({
            'src/db/pool.ts': 'let current = null\nexport const pools = new Map()\nexport const names = ["a"]\n',
            'src/scope/scope.ts': 'let storage = null\n',
        })
        const problems = checkLayers(root)
        assert.equal(problems.length, 2)
        assert.match(problems[0]!, /db\/pool\.ts:1: module-level `let`/)
        assert.match(problems[1]!, /db\/pool\.ts:2: a module-level Map or Set is mutable state/)
    })

    test('Date and process.env stay in their modules', () => {
        const root = makeRepository({
            'src/config/config.ts': 'export const at = Date.now()\nexport const port = process.env.PORT\n',
        })
        const problems = checkLayers(root)
        assert.equal(problems.length, 2)
        assert.match(problems[0]!, /config\/config\.ts:1: read the time with now\(\)/)
        assert.match(problems[1]!, /config\/config\.ts:2: only src\/env reads process\.env/)
    })

    test("an internal provider uses only the public Registrar, as a package's does", () => {
        const allowed = makeRepository({
            'src/db/provider.ts': [
                "import type { Registrar } from '../foundation/index.ts'",
                'export const register = (app: Registrar) => app.singleton(Pool, () => new Pool())',
                '',
            ].join('\n'),
        })
        assert.deepEqual(checkLayers(allowed), [])
        const reaching = makeRepository({
            'src/db/provider.ts': [
                "import { defineProvider } from '../foundation/index.ts'",
                'export const p = (app: Application) => app.container.singleton(Pool, () => new Pool(), { internal: true })',
                '',
            ].join('\n'),
        })
        const problems = checkLayers(reaching)
        assert.equal(problems.length, 3)
        assert.match(problems[0]!, /db\/provider\.ts:1: an internal provider imports `foundation` with `import type` only/)
        assert.match(
            problems[1]!,
            /db\/provider\.ts:2: an internal provider uses only the public Registrar, which has no `\{ internal: true \}`/,
        )
        assert.match(problems[2]!, /db\/provider\.ts:2: an internal provider never reaches the Application/)
    })

    test('a module missing from layers.json fails', () => {
        const root = makeRepository({ 'src/mystery/index.ts': 'export {}\n' })
        assert.match(checkLayers(root)[0]!, /module `mystery` is not listed in tools\/layers\.json/)
    })

    test('finds every import form', () => {
        const imports = findImports("import a from 'a'\nimport {\n  b,\n} from 'b'\nexport * from 'c'\nimport 'd'\nawait import('e')\n")
        assert.deepEqual(
            imports.map((found) => found.specifier),
            ['a', 'b', 'c', 'd', 'e'],
        )
        assert.equal(imports[1]!.line, 4)
    })

    test('ignores import text in strings, template literals, comments and regular expressions', () => {
        const open = '$' + '{' // a template placeholder, written into the source under test
        const source = [
            "import a from 'a'",
            `const stub = \`import { x } from 'mimarjs/http'\n${open}\`nested from 'n'\`}import('t')\``,
            `const quoted = "import { y } from 'mimarjs/view'"`,
            "// import z from 'z'",
            "/* export * from 'w' */",
            "const pattern = /from 'r'/",
            "const half = 1 / 2; import('b')",
            `const done = \`${open}'s'}\` ; export { c } from 'c'`,
        ].join('\n')
        assert.deepEqual(
            findImports(source).map((found) => found.specifier),
            ['a', 'b', 'c'],
        )
    })
})

describe('check-exports', () => {
    test('a matching exports map has no problems', () => {
        assert.deepEqual(checkExports(makeRepository()), [])
    })

    test('an unlisted export fails', () => {
        const root = makeRepository({}, { exports: { ...exportsMap(), './internal': { default: './dist/internal.js' } } })
        assert.match(checkExports(root)[0]!, /exports\["\.\/internal"\] is not a public module/)
    })

    test('a public module without an entry fails', () => {
        const map = exportsMap()
        delete map['./db']
        assert.match(checkExports(makeRepository({}, { exports: map }))[0]!, /The public subpath "\.\/db" has no entry in the exports map/)
    })

    test('wildcards fail', () => {
        const root = makeRepository({}, { exports: { ...exportsMap(), './*': './dist/*.js' } })
        assert.match(checkExports(root)[0]!, /wildcards are not allowed/)
    })

    test('an entry pointing at the wrong files fails', () => {
        const root = makeRepository({}, { exports: { ...exportsMap(), './http': './dist/http/index.js' } })
        assert.match(checkExports(root)[0]!, /exports\["\.\/http"\] must be \{"mimar-source":"\.\/src\/http\/index\.ts"/)
    })

    test('a source directory that is not a module fails', () => {
        const root = makeRepository({ 'src/stray/thing.ts': 'export {}\n' })
        assert.match(checkExports(root).join('\n'), /src\/stray\/ is not a module listed in tools\/layers\.json/)
    })
})

describe('audit', () => {
    test('audits the runtime dependencies and every optional peer, not the development tools', () => {
        const root = makeRepository(
            {},
            {
                dependencies: { busboy: '^1.6.0' },
                peerDependencies: { pg: '^8.23.0' },
                devDependencies: { typescript: '^7.0.0' },
            },
        )
        assert.deepEqual(auditedPackages(root), { busboy: '^1.6.0', pg: '^8.23.0' })
    })
})

describe('api-snapshot', () => {
    function built() {
        const root = makeRepository({
            'dist/index.d.ts': 'export {};\n',
            'dist/db/index.d.ts': "export { db } from './db.js';\n//# sourceMappingURL=index.d.ts.map\n",
            'dist/db/db.d.ts': 'export declare function db(): void;\n',
            'dist/http/index.d.ts': 'export {};\n',
            'dist/validation/index.d.ts': 'export {};\n',
            'dist/auth/index.d.ts': 'export {};\n',
            'dist/client/index.d.ts': 'export {};\n',
            'dist/testing/index.d.ts': 'export {};\n',
            'dist/internal/hidden.d.ts': 'export declare const hidden: 1;\n',
        })
        return root
    }

    test('an up-to-date snapshot passes, and holds only what public entries reach', () => {
        const directory = built()
        assert.equal(updateSnapshot(directory), 8)
        assert.deepEqual(compareSnapshot(directory), [])
        assert.equal(readFileSync(join(directory, 'api', 'db', 'index.d.ts'), 'utf8'), "export { db } from './db.js';\n")
    })

    test('an API change without a snapshot update fails', () => {
        const directory = built()
        updateSnapshot(directory)
        writeFileSync(join(directory, 'dist', 'db', 'db.d.ts'), 'export declare function db(name: string): void;\n')
        const changes = compareSnapshot(directory)
        assert.match(
            changes[0]!,
            /^changed: api\/db\/db\.d\.ts\n {6}- export declare function db\(\): void;\n {6}\+ export declare function db\(name: string\): void;/,
        )
        assert.match(changes.at(-1)!, /run `pnpm api:update`/)
    })

    test('added and removed declarations fail', () => {
        const directory = built()
        updateSnapshot(directory)
        writeFileSync(join(directory, 'dist', 'db', 'index.d.ts'), "export { db } from './db.js';\nexport { pool } from './pool.js';\n")
        writeFileSync(join(directory, 'dist', 'db', 'pool.d.ts'), 'export declare const pool: 1;\n')
        writeFileSync(join(directory, 'dist', 'http', 'index.d.ts'), "export { db } from '../db/index.js';\n")
        const changes = compareSnapshot(directory).join('\n')
        assert.match(changes, /added: api\/db\/pool\.d\.ts/)
        assert.match(changes, /changed: api\/http\/index\.d\.ts/)
    })
})

describe('check-docs', () => {
    const root = join(import.meta.dirname, '..')
    const folders: string[] = []

    after(() => {
        for (const directory of folders) rmSync(directory, { recursive: true, force: true })
    })

    function docs(markdown: string) {
        const directory = mkdtempSync(join(tmpdir(), 'mimar-docs-'))
        folders.push(directory)
        mkdirSync(join(directory, 'docs'))
        mkdirSync(join(directory, 'app'))
        writeFileSync(join(directory, 'docs', 'guide.md'), markdown)
        writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'app', type: 'module', exports: { './*': './app/*.ts' } }))
        writeFileSync(join(directory, 'app', 'answer.ts'), 'export const answer: number = 42\n')
        return { root, docs: join(directory, 'docs'), fixture: directory }
    }

    test('extracts ts and tsx blocks, and only those', () => {
        const extracted = extractSamples('# A\n\n```ts\nconst a = 1\n```\n\n```tsx\nconst b = <p />\n```\n\n```js\nno\n```\n', 'a.md')
        assert.deepEqual(
            extracted.samples.map(({ line, language, code }) => ({ line, language, code })),
            [
                { line: 4, language: 'ts', code: 'const a = 1' },
                { line: 8, language: 'tsx', code: 'const b = <p />' },
            ],
        )
        assert.deepEqual(extracted.problems, [])
    })

    test('a setup comment goes above the sample, or around it at /* sample */', () => {
        const above = extractSamples('<!-- setup\ndeclare const a: number\n-->\n\n```ts\na + 1\n```\n', 'a.md').samples[0]!
        assert.equal(above.code, 'a + 1')
        assert.deepEqual(above.lines, [
            { text: 'declare const a: number', line: 2, hidden: true },
            { text: 'a + 1', line: 6, hidden: false },
        ])
        const around = extractSamples('<!-- setup\nfunction f() {\n/* sample */\n}\n-->\n```ts\nreturn 1\n```\n', 'a.md').samples[0]!
        assert.deepEqual(
            around.lines.map((line) => line.text),
            ['function f() {', 'return 1', '}'],
        )
    })

    test('a skipped sample, a misplaced setup, an unclosed block and broken json are problems', () => {
        assert.deepEqual(extractSamples('<!-- snippet -->\n```ts\npartial(\n```\n', 'a.md').problems, [
            'a.md:1 skips the sample after it, and every sample is checked: give it a setup comment instead.',
        ])
        assert.deepEqual(extractSamples('<!-- setup\nconst a = 1\n-->\nText.\n', 'a.md').problems, [
            'a.md:1 has a setup comment, but a ts or tsx block does not follow it.',
        ])
        assert.deepEqual(extractSamples('<!-- setup\nconst a = 1\n-->\n```bash\nls\n```\n', 'a.md').problems, [
            'a.md:1 has a setup comment before a bash block; setup is for ts and tsx.',
        ])
        assert.deepEqual(extractSamples('```ts\nconst a = 1\n', 'a.md').problems, ['a.md:1 opens a code block that is never closed.'])
        const json = extractSamples('```json\n{ "a": 1, }\n```\n\n```json\n{ "b": 2 }\n```\n', 'a.md')
        assert.equal(json.json, 2)
        assert.equal(json.problems.length, 1)
        assert.match(json.problems[0]!, /^a\.md:2 has a json block that does not parse: /)
    })

    test('correct samples pass, using the fixture application', () => {
        const result = checkDocs(docs("# Guide\n\n```ts\nimport { answer } from 'app/answer'\nconst doubled: number = answer * 2\n```\n"))
        assert.deepEqual(result, { samples: 1, json: 0, problems: [] })
    })

    test('a sample with a type error fails, pointing at the guide line', () => {
        const result = checkDocs(
            docs("# Guide\n\nText.\n\n```ts\nimport { answer } from 'app/answer'\nconst wrong: string = answer\n```\n"),
        )
        assert.equal(result.samples, 1)
        assert.match(result.problems[0]!, /^docs\/guide\.md:7:7 error TS2322: Type 'number' is not assignable to type 'string'\./)
    })

    test('an error in the setup names the setup line', () => {
        const result = checkDocs(
            docs("# Guide\n\n<!-- setup\nimport { answer } from 'app/answer'\nconst wrong: string = answer\n-->\n```ts\nwrong\n```\n"),
        )
        assert.match(result.problems[0]!, /^docs\/guide\.md:5:7 \(in its setup\) error TS2322:/)
    })

    test('browser code is told apart from server code', () => {
        assert.equal(isBrowserCode('const a = <p />', 'tsx'), true)
        assert.equal(isBrowserCode("import { router } from '@inertiajs/react'", 'ts'), true)
        assert.equal(isBrowserCode("import { echo } from '@laravel/echo-react'", 'ts'), true)
        assert.equal(isBrowserCode("const pages = import.meta.glob('./pages/**/*.tsx')", 'ts'), true)
        assert.equal(isBrowserCode("import { route } from 'mimarjs/routing'", 'ts'), false)
    })

    test('browser code is checked with the DOM, server code without it', () => {
        const result = checkDocs(
            docs(
                '# Guide\n\n```tsx\nexport const title: string = document.title\n```\n\n```ts\nexport const title: string = document.title\n```\n',
            ),
        )
        assert.equal(result.samples, 2)
        assert.equal(result.problems.length, 1)
        assert.match(result.problems[0]!, /^docs\/guide\.md:8:\d+ error TS\d+: Cannot find name 'document'/)
    })

    test('a partial run checks the named guides only', () => {
        const options = docs('# Guide\n\n```ts\nconst wrong: string = 1\n```\n')
        writeFileSync(join(options.docs, 'other.md'), '# Other\n\n```ts\nconst fine: number = 1\n```\n')
        assert.deepEqual(checkDocs({ ...options, only: ['other.md'] }), { samples: 1, json: 0, problems: [] })
    })
})

describe('copy-docs', () => {
    test('the copy leaves out HTML comments, but not those inside code blocks', () => {
        const guide = '# A\n\n<!-- setup\nconst a = 1\n-->\n```ts\na\n```\n\n<!-- one line -->\n```html\n<!-- kept -->\n```\n'
        assert.equal(withoutComments(guide), '# A\n\n```ts\na\n```\n\n```html\n<!-- kept -->\n```\n')
    })
})

describe('check-api-docs', () => {
    const folders: string[] = []

    after(() => {
        for (const directory of folders) rmSync(directory, { recursive: true, force: true })
    })

    function repository(files: Record<string, string>): string {
        const directory = mkdtempSync(join(tmpdir(), 'mimar-api-docs-'))
        folders.push(directory)
        for (const [file, text] of Object.entries(files)) {
            mkdirSync(dirname(join(directory, file)), { recursive: true })
            writeFileSync(join(directory, file), text)
        }
        return directory
    }

    test('reads the names each declaration file exports, following export *', () => {
        const directory = repository({
            'api/cache/index.d.ts':
                "export { cache, type CacheStore as Store } from './cache.ts';\nexport * from './lock.ts';\nexport * as drivers from './drivers.ts';\n",
            'api/cache/lock.d.ts':
                '/** A lock. */\nexport declare class Lock {\n}\nexport interface LockOptions {\n}\nexport type Owner = string;\n',
        })
        assert.deepEqual(exportedNames(join(directory, 'api', 'cache', 'index.d.ts')), [
            'Lock',
            'LockOptions',
            'Owner',
            'Store',
            'cache',
            'drivers',
        ])
    })

    test('counts names in code blocks and code spans, not in prose or hidden setup', () => {
        const directory = repository({
            'docs/cache.md':
                '# Cache\n\nCall `cache.get(key)` or read about Lock.\n\n<!-- setup\ndeclare const hidden: 1\n-->\n```ts\nconst store: CacheStore = remember()\n```\n',
            'docs/README.md': '`readme`\n',
        })
        const names = documentedNames(join(directory, 'docs'))
        for (const name of ['cache', 'get', 'key', 'CacheStore', 'remember']) assert.ok(names.has(name), name)
        for (const name of ['Lock', 'hidden', 'readme']) assert.ok(!names.has(name), name)
    })

    test('lists, per entry, each export that no guide shows', () => {
        const directory = repository({
            'package.json': JSON.stringify({
                name: 'mimarjs',
                exports: {
                    '.': { types: './dist/index.d.ts' },
                    './cache': { types: './dist/cache/index.d.ts' },
                },
            }),
            'api/index.d.ts': 'export declare function env(): string;\n',
            'api/cache/index.d.ts': 'export declare const cache: {};\nexport declare class CacheManager {\n}\n',
            'docs/cache.md': '# Cache\n\n`cache` and `env`.\n',
        })
        const result = checkApiDocs(directory, join(directory, 'docs'))
        assert.equal(result.exports, 3)
        assert.deepEqual(result.problems, [
            'mimarjs/cache: `CacheManager`',
            "Each export above appears in no guide. Show it in the guide for its module, in that guide's Reference section at least.",
        ])
    })
})

describe('check-starter-kits', () => {
    const folders: string[] = []
    after(() => {
        for (const directory of folders) rmSync(directory, { recursive: true, force: true })
    })

    /** A Git checkout named `name` holding `files`, added to the index. */
    function checkout(name: string, files: Record<string, string>): string {
        const parent = mkdtempSync(join(tmpdir(), 'mimar-kits-'))
        folders.push(parent)
        const root = join(parent, name)
        for (const [path, text] of Object.entries(files)) {
            mkdirSync(dirname(join(root, path)), { recursive: true })
            writeFileSync(join(root, path), text)
        }
        spawnSync('git', ['init', '--quiet'], { cwd: root })
        spawnSync('git', ['add', '--all'], { cwd: root })
        return root
    }

    const base = {
        'app/models/user.ts': 'export class User {}\n',
        'routes/web.ts': "route.get('/', welcome.show)\n",
        'README.md': '# Base\n',
    }

    test('a kit with the base files, its own changes to the routes and README, and files of its own passes', () => {
        const kit = checkout('react-starter-kit', {
            ...base,
            'app/models/user.ts': 'export class User {}\r\n',
            'routes/web.ts': "route.get('/', welcome.show)\nroute.get('/login', login.create)\n",
            'README.md': '# React\n',
            'app/http/handlers/auth/login.ts': 'export function create() {}\n',
        })
        assert.deepEqual(checkStarterKit(checkout('mimar', base), kit), [])
    })

    test('a shared file changed in one of them, or missing from the kit, fails', () => {
        const kit = checkout('react-starter-kit', { 'app/models/user.ts': 'export class User { name = "" }\n' })
        assert.deepEqual(checkStarterKit(checkout('mimar', base), kit, ['README.md']), [
            'app/models/user.ts differs between the base application and react-starter-kit: make the same change in both.',
            'routes/web.ts is in the base application but not in react-starter-kit: a kit is the base application plus its own files. Copy it over.',
        ])
    })

    /** A package.json with these dependencies, the check script given, and the base application's other fields. */
    function manifest(dependencies: Record<string, string>, check: string): string {
        return `${JSON.stringify({ name: 'app', type: 'module', scripts: { check, test: 'mimar test' }, dependencies }, null, 4)}\n`
    }

    const react = {
        ...base,
        'package.json': manifest({ '@inertiajs/react': '^3.11.0', mimarjs: '~0.0.1', react: '^19.3.1' }, 'tsc --noEmit -p resources/js'),
        'resources/js/app.tsx': 'createInertiaApp({})\n',
        'vite.config.ts': 'export default defineConfig({ plugins: [react()] })\n',
    }

    test('a kit whose pages use another library has its own pages, Vite settings and packages for them', () => {
        const kit = checkout('vue-starter-kit', {
            ...base,
            'package.json': manifest(
                { '@inertiajs/vue3': '^3.11.0', mimarjs: '~0.0.1', vue: '^3.5.47' },
                'vue-tsc --noEmit -p resources/js',
            ),
            'resources/js/app.ts': 'createInertiaApp({})\n',
            'resources/js/pages/Welcome.vue': '<template><h1>Welcome</h1></template>\n',
            'vite.config.ts': 'export default defineConfig({ plugins: [vue()] })\n',
        })
        assert.deepEqual(checkStarterKit(checkout('mimar', react), kit), [])
    })

    test("its package.json still has the base application's other packages and fields", () => {
        const kit = checkout('svelte-starter-kit', {
            ...base,
            'package.json': manifest({ '@inertiajs/svelte': '^3.11.0', mimarjs: '~0.0.2', svelte: '^5.60.2' }, 'svelte-check'),
        })
        assert.deepEqual(checkStarterKit(checkout('mimar', react), kit), [
            'package.json differs between the base application and svelte-starter-kit beyond the packages for the pages: make the same change in both.',
        ])
    })

    /** Leaves out the lines that end in an option's marker, as create-mimar does with none chosen. */
    const leaveOut = (text: string) => (text.includes('// @') ? text.replace(/^.*\/\/ @teams\n/gm, '') : null)

    test("a kit with options is compared without them, as create-mimar makes it, and only with the installer's code", () => {
        const kit = checkout('react-starter-kit', {
            ...base,
            'app/models/user.ts': "export class User {}\nexport { Team } from './team.ts' // @teams\n",
            'app/models/team.ts': 'export class Team {}\n',
            'create-mimar.json': '{ "options": { "teams": ["app/models/team.ts"] } }\n',
        })
        const mimar = checkout('mimar', base)
        assert.deepEqual(checkStarterKit(mimar, kit, ['README.md', 'routes/web.ts'], leaveOut), [])
        assert.deepEqual(checkStarterKit(mimar, kit, ['README.md', 'routes/web.ts']), [
            'react-starter-kit has options (create-mimar.json): compare it without them, as create-mimar makes it, with --installer <a checkout of mimarjs/installer>.',
        ])
    })

    test('the kits list the same server files for each option, and their own pages', () => {
        const options = (page: string, server: string[]) =>
            `${JSON.stringify({ options: { teams: [...server, `resources/js/pages/Settings/${page}`] } })}\n`
        const mimar = checkout('mimar', base)
        const react = checkout('react-starter-kit', { ...base, 'create-mimar.json': options('Teams.tsx', ['app/models/team.ts']) })
        const vue = checkout('vue-starter-kit', { ...base, 'create-mimar.json': options('Teams.vue', ['app/models/team.ts']) })
        const svelte = checkout('svelte-starter-kit', { ...base, 'create-mimar.json': options('Teams.svelte', []) })
        assert.deepEqual(checkKitServers(mimar, [react, vue]), [])
        assert.deepEqual(checkKitServers(mimar, [react, svelte]), [
            'create-mimar.json differs between react-starter-kit and svelte-starter-kit: the kits have the same server, so make the same change in every kit.',
        ])
    })

    test('the kits have the same server files, whatever their pages', () => {
        const server = {
            ...base,
            'app/http/handlers/auth/login.ts': 'export function create() {}\n',
            'tests/feature/login.test.ts': "test('signs in', () => {})\n",
        }
        const kits = [
            checkout('react-starter-kit', { ...server, 'resources/js/pages/Auth/Login.tsx': 'export default function Login() {}\n' }),
            checkout('vue-starter-kit', { ...server, 'resources/js/pages/Auth/Login.vue': '<template><form /></template>\n' }),
            checkout('svelte-starter-kit', {
                ...base,
                'app/http/handlers/auth/login.ts': 'export function create() { return 1 }\n',
                'app/http/handlers/auth/register.ts': 'export function create() {}\n',
            }),
        ]
        const mimar = checkout('mimar', base)
        assert.deepEqual(checkKitServers(mimar, kits.slice(0, 2)), [])
        assert.deepEqual(checkKitServers(mimar, kits), [
            'app/http/handlers/auth/login.ts differs between react-starter-kit and svelte-starter-kit: the kits have the same server, so make the same change in every kit.',
            'app/http/handlers/auth/register.ts is in svelte-starter-kit but not in react-starter-kit: the kits have the same server, so add it to every kit.',
            'tests/feature/login.test.ts is in react-starter-kit but not in svelte-starter-kit: the kits have the same server, so add it to every kit.',
        ])
    })
})
