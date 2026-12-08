// The local driver's own guarantees: symbolic links cannot lead a read, a write, a copy, a listing or a delete outside
// the root; writes are atomic; temporary files never show in a listing.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { LocalDisk, UnsafePathError } from '../../src/storage/index.ts'

const type = { contentType: 'text/plain' }
let base = ''
let root = ''
let outside = ''
let sibling = ''
let disk: LocalDisk

after(() => rm(base, { recursive: true, force: true }))

before(async () => {
    base = await mkdtemp(join(tmpdir(), 'mimar-local-'))
    root = join(base, 'disk')
    outside = join(base, 'outside')
    await mkdir(root)
    await mkdir(outside)
    await writeFile(join(outside, 'secret.txt'), 'top secret')
    // A folder next to the root whose name starts with the root's: inside by a prefix test, outside by a folder test.
    sibling = join(base, 'disk2')
    await mkdir(sibling)
    await writeFile(join(sibling, 'secret.txt'), 'next door')
    await symlink(sibling, join(root, 'next-door'), 'dir')
    await symlink(outside, join(root, 'escape'), 'dir')
    await symlink(join(outside, 'secret.txt'), join(root, 'secret-link.txt'), 'file')
    await mkdir(join(root, 'inside'))
    await writeFile(join(root, 'inside', 'kept.txt'), 'kept')
    await symlink(join(root, 'inside'), join(root, 'alias'), 'dir')
    disk = new LocalDisk({ root })
})

const escapes = (error: unknown) => error instanceof UnsafePathError && /symbolic link to outside the disk/.test(error.message)

describe('the local driver', () => {
    test('a link to a folder outside the root is refused for every operation', async () => {
        await assert.rejects(disk.read('escape/secret.txt'), escapes)
        await assert.rejects(disk.stat('escape/secret.txt'), escapes)
        await assert.rejects(disk.put('escape/planted.txt', new TextEncoder().encode('x'), type), escapes)
        await assert.rejects(disk.put('escape/new/deeper.txt', new TextEncoder().encode('x'), type), escapes)
        await assert.rejects(disk.copy('inside/kept.txt', 'escape/copy.txt'), escapes)
        await assert.rejects(disk.copy('escape/secret.txt', 'inside/stolen.txt'), escapes)
        await assert.rejects(disk.move('inside/kept.txt', 'escape/moved.txt'), escapes)
        await assert.rejects(disk.delete('escape/secret.txt'), escapes)
        await assert.rejects(disk.list('escape', true), escapes)
        await assert.rejects(disk.makeDirectory('escape/made'), escapes)
        await assert.rejects(disk.deleteDirectory('escape'), escapes)
        await assert.rejects(disk.localPath('escape/secret.txt'), escapes)
        assert.deepEqual(await readdir(outside), ['secret.txt'], 'nothing was written outside')
        assert.equal(await readFile(join(outside, 'secret.txt'), 'utf8'), 'top secret')
    })

    test("a link to a folder beside the root whose name starts with the root's name is refused", async () => {
        await assert.rejects(disk.read('next-door/secret.txt'), escapes)
        await assert.rejects(disk.stat('next-door/secret.txt'), escapes)
        await assert.rejects(disk.put('next-door/planted.txt', new TextEncoder().encode('x'), type), escapes)
        await assert.rejects(disk.delete('next-door/secret.txt'), escapes)
        await assert.rejects(disk.deleteDirectory('next-door'), escapes)
        await assert.rejects(disk.localPath('next-door/secret.txt'), escapes)
        assert.deepEqual(await readdir(sibling), ['secret.txt'], 'nothing was written beside the root')
        assert.equal(await readFile(join(sibling, 'secret.txt'), 'utf8'), 'next door')
    })

    test('a link to a file outside the root is refused', async () => {
        await assert.rejects(disk.read('secret-link.txt'), escapes)
        await assert.rejects(disk.put('secret-link.txt', new TextEncoder().encode('overwritten'), type), escapes)
        assert.equal(await readFile(join(outside, 'secret.txt'), 'utf8'), 'top secret')
    })

    test('a link that stays inside the root works, and listings skip links rather than follow them', async () => {
        const read = await disk.read('alias/kept.txt')
        assert.equal(await new Response(read!.body).text(), 'kept')
        const listing = await disk.list('', true)
        assert.ok(!listing.files.some((file) => file.startsWith('escape') || file === 'secret-link.txt'))
        assert.ok(!listing.directories.includes('escape'))
    })

    test('a failed write leaves the old file as it was and no temporary file behind', async () => {
        await disk.put('atomic/report.txt', new TextEncoder().encode('version 1'), type)
        const failing = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('version 2, half'))
            },
            pull(controller) {
                controller.error(new Error('the client went away'))
            },
        })
        await assert.rejects(disk.put('atomic/report.txt', failing, type), { message: 'the client went away' })
        assert.equal(await readFile(join(root, 'atomic', 'report.txt'), 'utf8'), 'version 1')
        assert.deepEqual(await readdir(join(root, 'atomic')), ['report.txt'])
    })

    test('a temporary file of a write in progress never shows in a listing', async () => {
        await writeFile(join(root, 'inside', `.kept.txt.${crypto.randomUUID()}.tmp`), 'partial')
        assert.deepEqual((await disk.list('inside', false)).files, ['inside/kept.txt'])
    })

    test('deleting a folder as a file says to use deleteDirectory()', async () => {
        await assert.rejects(disk.delete('inside'), {
            code: 'E_STORAGE_IS_DIRECTORY',
            message: 'inside is a folder. Remove it with deleteDirectory().',
        })
    })
})
