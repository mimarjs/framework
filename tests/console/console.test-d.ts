import { assertTrue, type Equal } from '../../src/support/index.ts'
import { arg, defineCommand, flag } from '../../src/console/command.ts'

defineCommand({
    name: 'posts:publish',
    description: 'Publish a draft post.',
    args: {
        id: arg.number('The ID.'),
        title: arg.string('The title.').optional(),
        mode: arg.enum(['draft', 'live'], 'Mode.').default('live'),
        tags: arg.string('Tags.').variadic(),
    },
    flags: {
        force: flag.boolean('Force.'),
        at: flag.string('When.').optional(),
        retries: flag.number('Retries.').default(3),
        notify: flag.string('Who.').repeatable(),
    },
    run({ args, flags }) {
        assertTrue<Equal<typeof args.id, number>>()
        assertTrue<Equal<typeof args.title, string | undefined>>()
        assertTrue<Equal<typeof args.mode, 'draft' | 'live'>>()
        assertTrue<Equal<typeof args.tags, string[]>>()
        assertTrue<Equal<typeof flags.force, boolean>>()
        assertTrue<Equal<typeof flags.at, string | undefined>>()
        assertTrue<Equal<typeof flags.retries, number>>()
        assertTrue<Equal<typeof flags.notify, string[]>>()
        // @ts-expect-error — no such argument
        args.missing
        // @ts-expect-error — a default must have the argument's type
        arg.number('x').default('three')
    },
})
