// The local and memory drivers pass the disk conformance suite.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { LocalDisk, MemoryDisk } from '../../src/storage/index.ts'
import { testDiskDriver } from '../../src/testing/conformance/index.ts'
import { TestClock } from '../../src/time/index.ts'

const roots: string[] = []

after(async () => {
    for (const root of roots) await rm(root, { recursive: true, force: true })
})

testDiskDriver('local', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mimar-disk-'))
    roots.push(root)
    return new LocalDisk({ root })
})
testDiskDriver('memory', () => new MemoryDisk({ clock: new TestClock() }), { keepsContentType: true })
