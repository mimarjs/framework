import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { generateKey } from 'mimar/crypt'

const root = join(import.meta.dirname, '..', '..')
const main = join(root, 'main.ts')

test('a broken environment prints every startup problem at once', () => {
    const result = spawnSync(process.execPath, ['--conditions=mimar-source', main, 'route:list'], {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, APP_KEY: '', SERVER_PORT: 'eighty', LOG_CHANNEL: 'stderr,papertrail', APP_DEBUG: 'maybe' },
    })
    assert.equal(result.status, 1)
    assert.equal(
        result.stderr,
        [
            'Mimar could not start. 4 problems were found:',
            '',
            '  1. APP_DEBUG is "maybe", which is not true or false. Use true or false (1/0, yes/no and on/off also work).',
            '  2. SERVER_PORT is "eighty", which is not a number.',
            '  3. LOG_CHANNEL names the channel "papertrail", which is not registered. The channels are: stderr, stdout, daily and null.',
            '  4. APP_KEY is missing. Generate one with: mimar key:generate',
            '',
        ].join('\n'),
    )
})

test('node main.ts serves, answers, and stops gracefully on SIGTERM', async () => {
    const server = spawn(process.execPath, ['--conditions=mimar-source', main, 'serve', '--port=0'], {
        cwd: root,
        env: { PATH: process.env.PATH, APP_KEY: generateKey(), APP_ENV: 'local', LOG_CHANNEL: 'null' },
    })
    let output = ''
    server.stdout.on('data', (chunk) => (output += chunk))
    const url = await new Promise<string>((resolve, reject) => {
        server.stdout.on('data', () => {
            const match = /at (http:\/\/\S+) /.exec(output)
            if (match) resolve(match[1]!)
        })
        server.once('exit', () => reject(new Error(`the server exited: ${output}`)))
    })
    const response = await fetch(`${url}/api/greetings`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { data: [] })
    const exited = new Promise<number | null>((resolve) => server.once('exit', resolve))
    server.kill('SIGTERM')
    assert.equal(await exited, 0)
})
