// The local and memory drivers pass the disk conformance suite.
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalDisk, MemoryDisk } from '../../src/storage/index.ts'
import { testDiskDriver } from '../../src/testing/conformance/index.ts'
import { TestClock } from '../../src/time/index.ts'

testDiskDriver('local', async () => new LocalDisk({ root: await mkdtemp(join(tmpdir(), 'mimar-disk-')) }))
testDiskDriver('memory', () => new MemoryDisk({ clock: new TestClock() }), { keepsContentType: true })
