import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isHiddenPath } from '../../src/support/paths.ts'

test('a path is hidden when a segment starts with a dot, except .well-known; a backslash separates too', () => {
    for (const path of ['.env', '/.env', 'css/.cache', '.git/config', '.well-known/.private', '.well-knownx/a.txt', '.well-known.bak']) {
        assert.equal(isHiddenPath(path), true, path)
    }
    for (const path of ['css\\.cache', '.well-known\\.private', 'a/b\\.git\\config']) assert.equal(isHiddenPath(path), true, path)
    for (const path of [
        '/',
        'css/app.css',
        'a.b/c.d',
        '.well-known/security.txt',
        '/.well-known/acme-challenge/x',
        '.well-known\\security.txt',
    ]) {
        assert.equal(isHiddenPath(path), false, path)
    }
})
