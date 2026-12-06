// Boot refuses an input that a handler file or app/http/inputs exports without saying who may send it.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Application, StartupError } from 'mimarjs'
import { generateKey } from 'mimarjs/crypt'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'inputs-app')
const env = { APP_KEY: generateKey(), LOG_CHANNEL: 'null' }

test('an exported input without .authorize(...) stops the application from starting', async () => {
    const app = Application.configure({ basePath }).create().fresh({ env })
    await assert.rejects(app.boot(), (error: unknown) => {
        assert.ok(error instanceof StartupError)
        const problems = error.problems.filter((problem) => problem.code === 'E_INPUT_NOT_AUTHORIZED')
        assert.equal(problems.length, 1)
        assert.match(
            problems[0]?.message ?? '',
            /^app\/http\/handlers\/posts\.ts StorePost is an input without \.authorize\(\.\.\.\), so no handler can validate it\. Say who may send it: \.authorize\(anyone\), \.authorize\(authenticated\) or \.authorize\(\(\) => can\(PostPolicy\.create\)\)\./,
        )
        return true
    })
})

test('the check follows the folders withDiscovery() names, and can be switched off', async () => {
    const off = Application.configure({ basePath }).withDiscovery({ handlers: false }).create().fresh({ env })
    await off.boot()
    await off.close()
    const moved = Application.configure({ basePath })
        .withDiscovery({ handlers: false, inputs: 'app/http/handlers' })
        .create()
        .fresh({ env })
    await assert.rejects(moved.boot(), /StorePost is an input without \.authorize/)
})
