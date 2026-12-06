// Builds a throwaway copy of the repository layout for the tools' own tests, removed when the tests end.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after } from 'node:test'

const roots: string[] = []

after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
})

export const layers = {
    layers: ['support', 'core', 'infrastructure', 'domain plumbing', 'http', 'composed', 'foundation'],
    modules: {
        support: { layer: 0 },
        errors: { layer: 0 },
        scope: { layer: 1 },
        config: { layer: 1 },
        db: { layer: 2, subpath: './db' },
        http: { layer: 4, subpath: './http' },
        validation: { layer: 4, subpath: './validation' },
        auth: { layer: 4, subpath: './auth' },
        client: { layer: 4, subpath: './client' },
        foundation: { layer: 6 },
        testing: { layer: 6, subpath: './testing' },
    },
    sameLayer: [
        { from: 'testing', to: 'foundation', why: 'test' },
        { from: 'client', to: 'http', why: 'types only' },
    ],
    forbidden: [
        { from: 'validation', to: 'db', why: 'database rules are contributed by model' },
        { from: 'http', to: 'auth', why: 'auth is middleware' },
    ],
    foundationImporters: ['testing'],
    mutableStateAllowed: ['scope/scope.ts'],
    browserSafe: ['client'],
}

function entry(directory: string) {
    return { 'mimar-source': `./src/${directory}index.ts`, types: `./dist/${directory}index.d.ts`, default: `./dist/${directory}index.js` }
}

export function exportsMap(): Record<string, unknown> {
    const map: Record<string, unknown> = { '.': entry('') }
    for (const [name, module] of Object.entries(layers.modules)) {
        if ('subpath' in module) map[module.subpath] = entry(`${name}/`)
    }
    map['./package.json'] = './package.json'
    return map
}

/** A repository with every module of `layers` present and valid, plus `files` written over it. */
export function makeRepository(files: Record<string, string> = {}, manifest: Record<string, unknown> = {}): string {
    const root = mkdtempSync(join(tmpdir(), 'mimar-tools-'))
    roots.push(root)
    const all: Record<string, string> = {
        'tools/layers.json': JSON.stringify(layers),
        'package.json': JSON.stringify({ name: 'mimarjs', exports: exportsMap(), ...manifest }),
        'src/index.ts': 'export {}\n',
    }
    for (const name of Object.keys(layers.modules)) all[`src/${name}/index.ts`] = 'export {}\n'
    Object.assign(all, files)
    for (const [path, text] of Object.entries(all)) {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), text)
    }
    return root
}
