// Workers as real processes (tests/fixtures/processes/queue-worker.ts), for what cannot happen inside the test
// process: a worker killed with SIGKILL mid-job, a job that blocks the event loop, and a hung job ending its worker.
import assert from 'node:assert/strict'
import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const script = fileURLToPath(new URL('../fixtures/processes/queue-worker.ts', import.meta.url))
const run = promisify(execFile)

function node(directory: string, ...args: string[]) {
    return run(process.execPath, ['--conditions=mimar-source', script, directory, ...args], { timeout: 60_000 })
}

function start(
    directory: string,
    ...args: string[]
): { child: ChildProcess; output: () => string; exited: Promise<{ code: number | null; signal: string | null }> } {
    const child = spawn(process.execPath, ['--conditions=mimar-source', script, directory, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout!.on('data', (chunk) => {
        output += String(chunk)
    })
    child.stderr!.on('data', (chunk) => {
        output += String(chunk)
    })
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        child.on('exit', (code, signal) => resolve({ code, signal }))
    })
    return { child, output: () => output, exited }
}

/** Waits for a marker file a job writes, for at most `ms`. */
async function marked(directory: string, name: string, ms = 20_000): Promise<boolean> {
    const until = performance.now() + ms
    while (performance.now() < until) {
        if (existsSync(join(directory, name))) return true
        await wait(20)
    }
    return false
}

async function inDirectory(body: (directory: string) => Promise<void>) {
    const directory = await mkdtemp(join(tmpdir(), 'mimar-queue-'))
    try {
        await body(directory)
    } finally {
        await rm(directory, { recursive: true, force: true })
    }
}

describe('workers in processes of their own', { timeout: 90_000 }, () => {
    test('a worker killed with SIGKILL mid-job has its job reserved again after QUEUE_RETRY_AFTER', async () => {
        await inDirectory(async (directory) => {
            await node(directory, 'setup', 'interrupted')
            const worker = start(directory, 'work', '-')
            assert.ok(await marked(directory, 'started-1'), `the job started\n${worker.output()}`)
            worker.child.kill('SIGKILL')
            await worker.exited

            const reserved = await node(directory, 'work', '-', '--stop-when-empty')
            assert.equal(existsSync(join(directory, 'started-2')), false, `still reserved by the killed worker\n${reserved.stdout}`)

            await wait(3_200)
            const again = await node(directory, 'work', '-', '--stop-when-empty')
            assert.ok(existsSync(join(directory, 'done')), `the second attempt ran\n${again.stdout}${again.stderr}`)
            assert.match(again.stdout, /interrupted \S+ running \(attempt 2\)/)
            assert.match(again.stdout, /interrupted \S+ done in/)
        })
    })

    test('a job that blocks the event loop past its timeout and the grace is killed by the watchdog', async () => {
        await inDirectory(async (directory) => {
            await node(directory, 'setup', 'blocking')
            const worker = start(directory, 'work', '-')
            const { code, signal } = await worker.exited
            assert.ok(existsSync(join(directory, 'started-1')))
            assert.equal(existsSync(join(directory, 'done')), false, 'the loop was stopped before it finished')
            if (process.platform === 'win32') assert.notEqual(code, 0)
            else assert.equal(signal, 'SIGKILL')
            assert.match(
                worker.output(),
                /The job "blocking" has blocked the event loop for \d+ seconds, past its timeout and QUEUE_TIMEOUT_GRACE/,
            )
        })
    })

    test('a hung job ends its worker with exit code 1, for its supervisor to restart it', async () => {
        await inDirectory(async (directory) => {
            await node(directory, 'setup', 'hanging')
            const worker = start(directory, 'work', '-')
            const { code } = await worker.exited
            assert.equal(code, 1, worker.output())
            assert.match(worker.output(), /A job is hung: the worker exits with code 1\./)
            assert.match(worker.output(), /hanging \S+ failed: The job "hanging" was still running/)
        })
    })
})
