// Every public subpath of the package resolves and loads, through the same `exports` map users import from.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as {
    exports: Record<string, unknown>
}

test('every public subpath loads', async () => {
    const subpaths = Object.keys(manifest.exports).filter((subpath) => subpath !== './package.json')
    assert.ok(subpaths.length > 30)
    for (const subpath of subpaths) {
        const specifier = subpath === '.' ? 'mimarjs' : `mimarjs/${subpath.slice(2)}`
        const loaded: unknown = await import(specifier)
        assert.equal(typeof loaded, 'object', specifier)
    }
})

test('internal modules are not reachable', async () => {
    for (const specifier of ['mimarjs/scope', 'mimarjs/foundation', 'mimarjs/src/http/index.ts', 'mimarjs/dist/index.js']) {
        await assert.rejects(import(specifier), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }, specifier)
    }
})
