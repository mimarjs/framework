// Fuzz tests for what a disk is given: paths and the names a MIME type is read from. Whatever the path, it is refused
// with E_STORAGE_PATH or comes back relative, without `..`, controls or backslashes, so that joined to a disk's root it
// stays inside; and every name has a MIME type that is a string.
import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { describe, test } from 'node:test'
import { directoryPath, filePath, joinPath, mimeTypeOf, UnsafePathError } from '../../src/storage/index.ts'
import { forAll, hostile, type Random } from '../fixtures/fuzz.ts'

const pieces = [...hostile, '..', '.', '/', '//', '\\', 'C:', 'c:', '..\\', './', '../', 'a', 'b.txt', '\u0085', ' ']

function path(random: Random): string {
    return random.string(pieces, 12)
}

/** Joined to a root, the path stays inside it. */
function assertInside(relative: string) {
    assert.ok(!relative.startsWith('/'), relative)
    assert.ok(!relative.split('/').includes('..'), relative)
    assert.ok(!relative.includes('\\'), relative)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this checks for.
    assert.ok(!/[\u0000-\u001f\u007f]/.test(relative), relative)
    const root = '/srv/disk'
    const joined = posix.join(root, relative)
    assert.ok(joined === root || joined.startsWith(`${root}/`), `${relative} leads to ${joined}`)
}

function attempt(run: () => string): string | null {
    try {
        return run()
    } catch (error) {
        assert.ok(error instanceof UnsafePathError, `threw ${String(error)}`)
        assert.equal(error.code, 'E_STORAGE_PATH')
        return null
    }
}

describe('disk paths', () => {
    test('a file path stays inside the disk or is refused with E_STORAGE_PATH', async () => {
        await forAll(path, (input) => {
            const file = attempt(() => filePath(input))
            if (file === null) return
            assertInside(file)
            assert.notEqual(file, '')
            assert.equal(filePath(file), file)
        })
    })

    test('a folder path stays inside the disk or is refused with E_STORAGE_PATH', async () => {
        await forAll(path, (input) => {
            const folder = attempt(() => directoryPath(input))
            if (folder !== null) assertInside(folder)
        })
    })

    test('a folder joined with a file name stays inside the disk or is refused', async () => {
        await forAll(
            (random) => ({ folder: path(random), name: random.string(pieces, 6) }),
            ({ folder, name }) => {
                const joined = attempt(() => joinPath(folder, name))
                if (joined !== null) assertInside(joined)
            },
        )
    })
})

describe('MIME types', () => {
    test('every name has a MIME type, and only the extension decides it', async () => {
        const extensions = ['txt', 'TXT', 'html', 'svg', 'png', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']
        await forAll(
            (random) => `${random.string(pieces, 8)}.${random.chance(0.5) ? random.pick(extensions) : random.string(hostile, 4)}`,
            (name) => {
                const type = mimeTypeOf(name)
                assert.equal(typeof type, 'string', `${name} gave ${String(type)}`)
                assert.match(type, /^[a-z]+\/[a-z0-9.+-]+$/)
                const base = name.slice(name.lastIndexOf('/') + 1)
                const dot = base.lastIndexOf('.')
                // A name that starts with its only dot, `.env`, has no extension.
                if (dot > 0) assert.equal(mimeTypeOf(`other${base.slice(dot)}`), type)
                else assert.equal(type, 'application/octet-stream')
            },
        )
    })
})
