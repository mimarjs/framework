// Forces garbage collection in a test, for code that must survive one.
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

/** Collects garbage and lets finalizers run, as a busy process might between receiving a response and reading it. */
export async function collectGarbage(): Promise<void> {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    for (let turn = 0; turn < 5; turn++) {
        gc()
        await new Promise((resolve) => setImmediate(resolve))
    }
}
