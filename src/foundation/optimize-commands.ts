// `mimar optimize` and `mimar optimize:clear`, as Laravel's: the discovery manifest a production boot reads, then the
// commands providers added with `app.optimizes()`. `--except` skips tasks by key or by command.
import { defineCommand, flag, type Io } from '../console/index.ts'
import { currentApplication } from '../scope/index.ts'
import type { Application } from './application.ts'
import { manifestFile, removeManifest, writeManifest } from './discovery.ts'

interface Task {
    readonly key: string
    readonly command: string | null
    /** What was done, for the line written once it is. */
    readonly run: () => Promise<string>
}

const exceptFlag = flag.string('Skip these tasks, by key or by command, separated by commas: --except=discovery,icons.').optional()

function skipped(task: Task, except: string | undefined): boolean {
    const names = (except ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '')
    return names.includes(task.key) || (task.command !== null && names.includes(task.command))
}

/** A provider's command, run in this application; its output is shown only when it fails. */
function commandTask(application: Application, key: string, command: string): Task {
    return {
        key,
        command,
        run: async () => {
            const result = await application.command(command)
            if (result.exitCode !== 0) {
                const output = `${result.errorOutput}${result.output}`.trim()
                throw new Error(`${command} exited with ${result.exitCode}${output === '' ? '.' : `:\n${output}`}`)
            }
            return command
        },
    }
}

async function runTasks(io: Io, tasks: readonly Task[], except: string | undefined): Promise<number> {
    let failed = false
    for (const task of tasks) {
        if (skipped(task, except)) continue
        try {
            io.success(`${task.key}: ${await task.run()}`)
        } catch (error) {
            failed = true
            io.error(`${task.key}: ${(error as Error).message}`)
        }
    }
    return failed ? 1 : 0
}

const optimize = defineCommand({
    name: 'optimize',
    description: `Write what discovery finds into ${manifestFile}, for a production boot, and run the optimize commands of providers.`,
    flags: { except: exceptFlag },
    async run({ flags, io }) {
        const application = currentApplication('mimar optimize') as Application
        io.info('Caching what the application needs to boot.')
        const tasks: Task[] = [
            {
                key: 'discovery',
                command: null,
                run: async () => {
                    const count = writeManifest(application.basePath, application.discoveryFolders)
                    return `${count} ${count === 1 ? 'file' : 'files'} in ${manifestFile}`
                },
            },
        ]
        for (const task of application.optimizeTasks) {
            if (task.optimize !== null) tasks.push(commandTask(application, task.key, task.optimize))
        }
        return runTasks(io, tasks, flags.except)
    },
})

const optimizeClear = defineCommand({
    name: 'optimize:clear',
    description: 'Remove what mimar optimize wrote, clear the default cache store, and run the clear commands of providers.',
    flags: { except: exceptFlag },
    async run({ flags, io }) {
        const application = currentApplication('mimar optimize:clear') as Application
        io.info('Clearing what the application cached.')
        const tasks: Task[] = [
            {
                key: 'discovery',
                command: null,
                run: async () => (removeManifest(application.basePath) ? `removed ${manifestFile}` : `there was no ${manifestFile}`),
            },
            commandTask(application, 'cache', 'cache:clear'),
        ]
        for (const task of application.optimizeTasks) {
            if (task.clear !== null) tasks.push(commandTask(application, task.key, task.clear))
        }
        return runTasks(io, tasks, flags.except)
    },
})

export const optimizeCommands = Object.freeze([optimize, optimizeClear])
