// Tests of the repository checks themselves: each check must fail on the defect it exists to catch, with a message
// that names the fix.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { compareSnapshot, updateSnapshot } from './api-snapshot.ts'
import { checkDocs, extractSamples } from './check-docs.ts'
import { checkExports } from './check-exports.ts'
import { checkLayers, findImports } from './check-layers.ts'
import { exportsMap, makeRepository } from './fixture.ts'

describe('check-layers', () => {
    test('a valid repository has no problems', () => {
        const root = makeRepository({
            'packages/mimar/src/config/config.ts':
                "import { MimarError } from '../errors/index.ts'\nexport const read = () => MimarError\n",
            'packages/mimar/src/testing/harness.ts': "import '../foundation/index.ts'\n",
        })
        assert.deepEqual(checkLayers(root), [])
    })

    test('importing a higher layer fails', () => {
        const root = makeRepository({ 'packages/mimar/src/config/config.ts': "import { x } from '../http/index.ts'\n" })
        const [problem] = checkLayers(root)
        assert.match(problem!, /src\/config\/config\.ts:1: `config` \(layer 1 core\) must not import `http` \(layer 4 http\)/)
    })

    test('a same-layer import needs to be listed', () => {
        const root = makeRepository({ 'packages/mimar/src/config/config.ts': "import { x } from '../scope/index.ts'\n" })
        assert.match(checkLayers(root)[0]!, /from the same layer \(1 core\)\. List the pair under sameLayer/)
    })

    test('a deep import into another module fails', () => {
        const root = makeRepository({ 'packages/mimar/src/http/kernel.ts': "import { x } from '../errors/errors.ts'\n" })
        assert.match(checkLayers(root)[0]!, /import `errors` through its index\.ts, not `errors\/errors\.ts`/)
    })

    test('a forbidden pair fails whatever the layers', () => {
        const root = makeRepository({ 'packages/mimar/src/validation/rules.ts': "import { db } from '../db/index.ts'\n" })
        assert.match(checkLayers(root)[0]!, /`validation` must not import `db`: database rules are contributed by model/)
    })

    test('only the listed modules import foundation', () => {
        const root = makeRepository({ 'packages/mimar/src/http/kernel.ts': "import '../foundation/index.ts'\n" })
        assert.match(checkLayers(root)[0]!, /nothing imports `foundation` except testing/)
    })

    test('layer 0 imports Node built-ins only, and packages must be dependencies', () => {
        const root = makeRepository(
            {
                'packages/mimar/src/support/types.ts': "import x from 'busboy'\n",
                'packages/mimar/src/http/body.ts': "import x from 'busboy'\nimport y from 'left-pad'\nimport { z } from 'mimar/http'\n",
            },
            { dependencies: { busboy: '1.6.0' } },
        )
        const problems = checkLayers(root)
        assert.equal(problems.length, 3)
        assert.match(problems[0]!, /http\/body\.ts:2: `left-pad` is not a dependency of packages\/mimar/)
        assert.match(problems[1]!, /http\/body\.ts:3: framework code imports other modules by relative path/)
        assert.match(problems[2]!, /support\/types\.ts:1: layer 0 \(support\) imports Node built-ins only/)
    })

    test('an index.ts holds only re-exports', () => {
        const root = makeRepository({
            'packages/mimar/src/db/index.ts':
                "export { db } from './db.ts'\nexport type { Query } from './query.ts'\nexport const helper = 1\n",
        })
        assert.match(checkLayers(root)[0]!, /an index\.ts holds only re-exports\. Move `export const helper = 1`/)
    })

    test('module-level mutable state fails outside the allowed file', () => {
        const root = makeRepository({
            'packages/mimar/src/db/pool.ts': 'let current = null\nexport const pools = new Map()\nexport const names = ["a"]\n',
            'packages/mimar/src/scope/scope.ts': 'let storage = null\n',
        })
        const problems = checkLayers(root)
        assert.equal(problems.length, 2)
        assert.match(problems[0]!, /db\/pool\.ts:1: module-level `let`/)
        assert.match(problems[1]!, /db\/pool\.ts:2: a module-level Map or Set is mutable state/)
    })

    test('Date and process.env stay in their modules', () => {
        const root = makeRepository({
            'packages/mimar/src/config/config.ts': 'export const at = Date.now()\nexport const port = process.env.PORT\n',
        })
        const problems = checkLayers(root)
        assert.equal(problems.length, 2)
        assert.match(problems[0]!, /config\/config\.ts:1: read the time with now\(\)/)
        assert.match(problems[1]!, /config\/config\.ts:2: only src\/env reads process\.env/)
    })

    test('a module missing from layers.json fails', () => {
        const root = makeRepository({ 'packages/mimar/src/mystery/index.ts': 'export {}\n' })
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
            `const stub = \`import { x } from 'mimar/http'\n${open}\`nested from 'n'\`}import('t')\``,
            `const quoted = "import { y } from 'mimar/view'"`,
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
        const root = makeRepository({ 'packages/mimar/src/stray/thing.ts': 'export {}\n' })
        assert.match(checkExports(root).join('\n'), /src\/stray\/ is not a module listed in tools\/layers\.json/)
    })
})

describe('api-snapshot', () => {
    function built() {
        const root = makeRepository({
            'packages/mimar/dist/index.d.ts': 'export {};\n',
            'packages/mimar/dist/db/index.d.ts': "export { db } from './db.js';\n//# sourceMappingURL=index.d.ts.map\n",
            'packages/mimar/dist/db/db.d.ts': 'export declare function db(): void;\n',
            'packages/mimar/dist/http/index.d.ts': 'export {};\n',
            'packages/mimar/dist/validation/index.d.ts': 'export {};\n',
            'packages/mimar/dist/auth/index.d.ts': 'export {};\n',
            'packages/mimar/dist/testing/index.d.ts': 'export {};\n',
            'packages/mimar/dist/internal/hidden.d.ts': 'export declare const hidden: 1;\n',
        })
        return join(root, 'packages', 'mimar')
    }

    test('an up-to-date snapshot passes, and holds only what public entries reach', () => {
        const directory = built()
        assert.equal(updateSnapshot(directory), 7)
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

    function docs(markdown: string) {
        const directory = mkdtempSync(join(tmpdir(), 'mimar-docs-'))
        mkdirSync(join(directory, 'docs'))
        mkdirSync(join(directory, 'app'))
        writeFileSync(join(directory, 'docs', 'guide.md'), markdown)
        writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'app', type: 'module', exports: { './*': './app/*.ts' } }))
        writeFileSync(join(directory, 'app', 'answer.ts'), 'export const answer: number = 42\n')
        return { root, docs: join(directory, 'docs'), fixture: directory }
    }

    test('extracts ts blocks and skips marked snippets', () => {
        const samples = extractSamples(
            '# A\n\n```ts\nconst a = 1\n```\n\n<!-- snippet -->\n```ts\npartial(\n```\n\n```js\nno\n```\n',
            'a.md',
        )
        assert.deepEqual(samples, [{ file: 'a.md', line: 4, code: 'const a = 1' }])
    })

    test('correct samples pass, using the fixture application', () => {
        const result = checkDocs(docs("# Guide\n\n```ts\nimport { answer } from 'app/answer'\nconst doubled: number = answer * 2\n```\n"))
        assert.deepEqual(result, { samples: 1, problems: [] })
    })

    test('a sample with a type error fails, pointing at the guide line', () => {
        const result = checkDocs(
            docs("# Guide\n\nText.\n\n```ts\nimport { answer } from 'app/answer'\nconst wrong: string = answer\n```\n"),
        )
        assert.equal(result.samples, 1)
        assert.match(result.problems[0]!, /^docs\/guide\.md:7:7 error TS2322: Type 'number' is not assignable to type 'string'\./)
    })
})
