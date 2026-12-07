import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, mock, test } from 'node:test'
import { MaintenanceMode } from '../../src/http/maintenance.ts'

const folder = mkdtempSync(join(tmpdir(), 'mimar-maintenance-'))
after(() => rmSync(folder, { recursive: true, force: true }))

describe('maintenance mode', () => {
    test('is off until the file exists', () => {
        const mode = new MaintenanceMode(join(folder, 'missing', 'down'))
        assert.equal(mode.active(), false)
        assert.equal(mode.data(), null)
    })

    test('activate and deactivate take effect at once in the same process', () => {
        const file = join(folder, 'storage', 'framework', 'down')
        const mode = new MaintenanceMode(file)
        assert.equal(mode.active(), false)
        mode.activate({ time: 1, secret: 'let-me-in', retry: 60 })
        assert.ok(existsSync(file))
        assert.deepEqual(mode.data(), { time: 1, secret: 'let-me-in', retry: 60 })
        assert.deepEqual(new MaintenanceMode(file).data(), { time: 1, secret: 'let-me-in', retry: 60 })
        mode.deactivate()
        assert.equal(existsSync(file), false)
        assert.equal(mode.active(), false)
    })

    test('reads the file at most once a second, so another process is noticed within a second', (context) => {
        let clock = 1000
        context.mock.method(performance, 'now', () => clock)
        const file = join(folder, 'other-process')
        const mode = new MaintenanceMode(file)
        assert.equal(mode.active(), false)
        writeFileSync(file, JSON.stringify({ time: 2, secret: null, retry: null }))
        clock += 999
        assert.equal(mode.active(), false)
        clock += 1
        assert.deepEqual(mode.data(), { time: 2, secret: null, retry: null })
        rmSync(file)
        clock += 500
        assert.equal(mode.active(), true)
        clock += 500
        assert.equal(mode.active(), false)
        mock.restoreAll()
    })

    test('a file that is not JSON still means down', () => {
        const file = join(folder, 'garbled')
        writeFileSync(file, 'down')
        assert.deepEqual(new MaintenanceMode(file).data(), { time: 0, secret: null, retry: null })
    })
})
