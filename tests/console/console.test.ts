import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { scope } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { arg, defineCommand, flag } from '../../src/console/command.ts'
import { ConsoleKernel, type RunOptions } from '../../src/console/kernel.ts'

function application() {
    const reported: unknown[] = []
    return {
        reported,
        clock: systemClock,
        environment: 'testing',
        timeZone: 'UTC',
        resolve: () => assert.fail('not used'),
        report: (error: unknown) => void reported.push(error),
    }
}

const publish = defineCommand({
    name: 'posts:publish',
    description: 'Publish a draft post.',
    args: { id: arg.number('The ID of the post to publish.'), tags: arg.string('Tags to add.').variadic().optional() },
    flags: {
        force: flag.boolean('Publish the post again if it is already published.').short('f'),
        at: flag.string('Publish time, ISO 8601.').optional(),
        channel: flag.enum(['web', 'mail'], 'Where to announce it.').default('web'),
        notify: flag.string('Who to tell.').repeatable(),
    },
    run({ args, flags, io }) {
        io.line(JSON.stringify({ args, flags, kind: scope().kind }))
        if (args.id === 0) return 3
    },
})

async function run(kernel: ConsoleKernel, argv: string[], options: RunOptions = {}) {
    let output = ''
    let errorOutput = ''
    const exitCode = await kernel.run(argv, {
        stdout: (text) => void (output += text),
        stderr: (text) => void (errorOutput += text),
        interactive: false,
        colors: false,
        environment: 'local',
        ...options,
    })
    return { exitCode, output, errorOutput }
}

describe('parsing', () => {
    const kernel = new ConsoleKernel(application(), [publish], '0.1.0')

    test('arguments and flags arrive typed, with defaults', async () => {
        const result = await run(kernel, [
            'posts:publish',
            '42',
            'news',
            'tech',
            '-f',
            '--at=2026-12-04',
            '--notify',
            'ada',
            '--notify',
            'bob',
        ])
        assert.equal(result.exitCode, 0)
        assert.deepEqual(JSON.parse(result.output), {
            args: { id: 42, tags: ['news', 'tech'] },
            flags: { force: true, at: '2026-12-04', channel: 'web', notify: ['ada', 'bob'] },
            kind: 'command',
        })
    })

    test('--no-flag turns a boolean off; omitted optional values are undefined', async () => {
        const result = await run(kernel, ['posts:publish', '1', '--no-force'])
        assert.deepEqual(JSON.parse(result.output).flags, { force: false, channel: 'web', notify: [] })
    })

    test('bad input prints the problem and the usage, and exits 2', async () => {
        for (const [argv, message] of [
            [['posts:publish'], 'The argument id is missing.'],
            [['posts:publish', 'abc'], 'The argument id must be a number, not "abc".'],
            [['posts:publish', '1', '--channel=sms'], '--channel must be one of web and mail, not "sms".'],
            [['posts:publish', '1', '--colour'], "Unknown option '--colour'"],
        ] as const) {
            const result = await run(kernel, [...argv])
            assert.equal(result.exitCode, 2, argv.join(' '))
            assert.ok(result.errorOutput.startsWith(message), `${result.errorOutput}`)
            assert.match(result.errorOutput, /Usage:\n {2}posts:publish \[options\] <id> \[tags\.\.\.\]/)
        }
    })

    test('a returned number is the exit code', async () => {
        assert.equal((await run(kernel, ['posts:publish', '0'])).exitCode, 3)
    })
})

describe('outcomes', () => {
    test('a thrown error is printed, reported once, and exits 1', async () => {
        const app = application()
        const failing = defineCommand({
            name: 'fail',
            description: 'Fails.',
            run() {
                throw new Error('Nothing to do.')
            },
        })
        const result = await run(new ConsoleKernel(app, [failing]), ['fail'])
        assert.equal(result.exitCode, 1)
        assert.equal(result.errorOutput, 'ERROR Nothing to do.\n')
        assert.equal(app.reported.length, 1)
    })

    test('an unknown command suggests close names', async () => {
        const result = await run(new ConsoleKernel(application(), [publish]), ['posts:publsh'])
        assert.equal(result.exitCode, 1)
        assert.equal(
            result.errorOutput,
            'The command "posts:publsh" does not exist. Did you mean posts:publish? Run "npx mimar list" to see every command.\n',
        )
    })

    test('a command with the same name replaces the earlier one', async () => {
        const replacement = defineCommand({ name: 'posts:publish', description: 'Replaced.', run: ({ io }) => io.line('replaced') })
        const kernel = new ConsoleKernel(application(), [publish, replacement])
        assert.equal((await run(kernel, ['posts:publish'])).output, 'replaced\n')
    })
})

describe('help and listing', () => {
    test('help is generated from the definitions', async () => {
        const result = await run(new ConsoleKernel(application(), [publish]), ['posts:publish', '--help'])
        assert.equal(result.exitCode, 0)
        assert.equal(
            result.output,
            [
                'Description:',
                '  Publish a draft post.',
                '',
                'Usage:',
                '  posts:publish [options] <id> [tags...]',
                '',
                'Arguments:',
                '  id    The ID of the post to publish.',
                '  tags  Tags to add.',
                '',
                'Options:',
                '  -f, --force           Publish the post again if it is already published.',
                '  --at=<value>          Publish time, ISO 8601.',
                '  --channel=<web|mail>  Where to announce it. (default: "web")',
                '  --notify=<value>      Who to tell. (repeatable)',
                '  -h, --help            Show help for the command',
                '  -q, --quiet           Write nothing but errors and JSON',
                '  -v, --verbose         Write more, including stack traces',
                '  -n, --no-interaction  Never ask a question; use defaults or fail',
                '  --no-color            Write without colours',
                '  --env=<name>          Run with APP_ENV set to <name>',
                '',
            ].join('\n'),
        )
    })

    test('the listing groups commands by prefix', () => {
        const hello = defineCommand({ name: 'hello', description: 'Says hello.', run: () => {} })
        const secret = defineCommand({ name: 'secret', description: 'Hidden.', hidden: true, run: () => {} })
        const kernel = new ConsoleKernel(application(), [publish, hello, secret], '0.1.0')
        assert.equal(
            kernel.listing(),
            [
                'Mimar 0.1.0',
                '',
                'Usage:',
                '  npx mimar <command> [options] [arguments]',
                '',
                'Available commands:',
                '  hello          Says hello.',
                ' posts',
                '  posts:publish  Publish a draft post.',
                '',
            ].join('\n'),
        )
    })
})

describe('io', () => {
    const asking = defineCommand({
        name: 'setup',
        description: 'Asks questions.',
        flags: { force: flag.boolean('Skip the production question.') },
        async run({ io }) {
            const name = await io.ask('Project name?', { default: 'demo' })
            const go = await io.confirm('Continue?')
            const fresh = await io.confirmInProduction('This deletes every table.')
            io.line(JSON.stringify({ name, go, fresh }))
        },
    })

    test('answers come from the test; an unanswered question fails with its text', async () => {
        const kernel = new ConsoleKernel(application(), [asking])
        const answered = await run(kernel, ['setup'], { answers: { 'Project name?': 'shop', 'Continue?': true } })
        assert.deepEqual(JSON.parse(answered.output), { name: 'shop', go: true, fresh: true })
        const missing = await run(kernel, ['setup'], { answers: { 'Project name?': 'shop' } })
        assert.equal(missing.exitCode, 1)
        assert.equal(
            missing.errorOutput,
            'ERROR The command needs an answer to "Continue?", but it cannot ask: the test gave no answer for it in `answers`. Pass the value as an argument or flag instead.\n',
        )
    })

    test('without a terminal, defaults are used and questions without one fail', async () => {
        const kernel = new ConsoleKernel(application(), [asking])
        const result = await run(kernel, ['setup', '--no-interaction'])
        assert.equal(result.exitCode, 1)
        assert.match(
            result.errorOutput,
            /needs an answer to "Continue\?", but it cannot ask: it is not running in a terminal, or --no-interaction was given/,
        )
    })

    test('in production a destructive step asks, and --force skips the question', async () => {
        const kernel = new ConsoleKernel(application(), [asking])
        const declined = await run(kernel, ['setup'], {
            environment: 'production',
            answers: {
                'Project name?': 'x',
                'Continue?': true,
                'This deletes every table. The application is in production. Continue?': false,
            },
        })
        assert.equal(JSON.parse(declined.output).fresh, false)
        const forced = await run(kernel, ['setup', '--force'], {
            environment: 'production',
            answers: { 'Project name?': 'x', 'Continue?': true },
        })
        assert.equal(JSON.parse(forced.output).fresh, true)
    })

    test('quiet writes nothing but errors and JSON; tables align', async () => {
        const report = defineCommand({
            name: 'report',
            description: 'Reports.',
            run({ io }) {
                io.info('starting')
                io.table(
                    ['Name', 'Count'],
                    [
                        ['posts', 12],
                        ['comments', 3],
                    ],
                )
                io.json({ ok: true })
            },
        })
        const kernel = new ConsoleKernel(application(), [report])
        assert.equal((await run(kernel, ['report', '--quiet'])).output, '{\n  "ok": true\n}\n')
        assert.equal(
            (await run(kernel, ['report'])).output,
            'INFO starting\n  Name      Count\n  ────────  ─────\n  posts     12\n  comments  3\n{\n  "ok": true\n}\n',
        )
    })
})

test('definitions are checked where they are written', () => {
    assert.throws(() => defineCommand({ name: 'Posts Publish', description: 'x', run: () => {} }), { code: 'E_INVALID_COMMAND_NAME' })
    assert.throws(
        () => defineCommand({ name: 'x', description: 'x', args: { a: arg.string('a').optional(), b: arg.string('b') }, run: () => {} }),
        { message: 'x: the required argument `b` comes after the optional `a`. Put required arguments first.' },
    )
})
