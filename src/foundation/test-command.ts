// `mimar test`: the application's tests on Node's test runner, with APP_ENV=testing. The starter's `npm test`.
import { spawn } from 'node:child_process'
import { arg, defineCommand, flag } from '../console/index.ts'
import { processEnvironment } from '../env/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Application } from './application.ts'
import { nodeFlags } from './dev.ts'

export const testCommand = defineCommand({
    name: 'test',
    description: "Run the tests in tests/**/*.test.ts on Node's test runner, with APP_ENV=testing.",
    args: { files: arg.string('Test files or globs to run in place of tests/**/*.test.ts.').optional().variadic() },
    flags: {
        filter: flag.string('Run only the tests whose name matches this pattern.').optional(),
        watch: flag.boolean('Run the tests again when a file changes.'),
        concurrency: flag.number('How many test files run at once.').optional(),
        coverage: flag.boolean('Report which lines the tests ran.'),
    },
    run({ args, flags, io }) {
        const application = currentApplication('mimar test') as Application
        const node = [...nodeFlags(process.execArgv), '--test']
        if (flags.watch) node.push('--watch')
        if (flags.filter !== undefined) node.push(`--test-name-pattern=${flags.filter}`)
        if (flags.concurrency !== undefined) node.push(`--test-concurrency=${flags.concurrency}`)
        if (flags.coverage) node.push('--experimental-test-coverage')
        const files = args.files.length > 0 ? args.files : ['tests/**/*.test.ts']
        return new Promise<number>((resolve) => {
            const child = spawn(process.execPath, [...node, ...files], {
                cwd: application.basePath,
                env: { ...processEnvironment(), APP_ENV: 'testing' },
                stdio: 'inherit',
            })
            child.once('error', (error) => {
                io.error(`The tests could not be started: ${error.message}`)
                resolve(1)
            })
            child.once('exit', (code) => resolve(code ?? 1))
        })
    },
})
