// Runs the starter's test suite in the current folder (`npm test`) and checks its wall time against the starterTests
// budget in budgets.json. The starter CI job runs it on Linux and Windows; the budget is checked on Linux, the platform
// it was set for, and the time is printed on both.
//
//   node ../framework/benchmarks/starter-tests.ts
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const budgets = JSON.parse(readFileSync(join(import.meta.dirname, 'budgets.json'), 'utf8')) as {
    starterTests: { maxSeconds: number; tolerancePercent: number }
}
const started = performance.now()
const run = spawnSync('npm test', { stdio: 'inherit', shell: true })
const seconds = Math.round((performance.now() - started) / 100) / 10
if (run.status !== 0) process.exit(run.status ?? 1)
const { maxSeconds, tolerancePercent } = budgets.starterTests
const shown = `The starter's tests took ${seconds} s; the budget is ${maxSeconds} s`
if (seconds <= maxSeconds) console.log(`${shown}.`)
else if (process.platform !== 'linux') console.log(`${shown}, checked on Linux only.`)
else if (seconds <= maxSeconds * (1 + tolerancePercent / 100))
    console.warn(`${shown}, which it misses within its ${tolerancePercent}% tolerance.`)
else {
    console.error(`${shown}, beyond its ${tolerancePercent}% tolerance.`)
    process.exitCode = 1
}
