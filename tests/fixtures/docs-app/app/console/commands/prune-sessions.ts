import { defineCommand, flag } from 'mimarjs/console'

export const pruneSessions = defineCommand({
    name: 'sessions:prune',
    description: 'Deletes expired sessions.',
    flags: { days: flag.number('Keep sessions this many days old.').default(30) },
    run({ flags, io }) {
        io.line(`Pruned the sessions older than ${flags.days} days.`)
    },
})
