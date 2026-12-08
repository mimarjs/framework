// MIME types from file names: the extension decides, in any case; a name without one, or with one no type is known
// for, is application/octet-stream.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mimeTypeOf } from '../../src/storage/index.ts'

test('the extension decides the MIME type', () => {
    const cases: [string, string][] = [
        ['reports/2026.csv', 'text/csv'],
        ['avatars/me.PNG', 'image/png'],
        ['a.b/readme', 'application/octet-stream'],
        ['.env', 'application/octet-stream'],
        ['archive.tar.gz', 'application/gzip'],
        ['unknown.xyz', 'application/octet-stream'],
        // Names of Object.prototype are not extensions with a type.
        ['a.constructor', 'application/octet-stream'],
        ['a.__proto__', 'application/octet-stream'],
        ['a.toString', 'application/octet-stream'],
    ]
    for (const [name, type] of cases) assert.equal(mimeTypeOf(name), type, name)
})
