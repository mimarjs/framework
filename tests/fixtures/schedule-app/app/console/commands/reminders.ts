import { defineCommand, flag } from 'mimarjs/console'
import { seen } from '../../../seen.ts'

export const sendReminders = defineCommand({
    name: 'reminders:send',
    description: 'Sends the reminders.',
    flags: { force: flag.boolean('Sends them again.') },
    run({ flags, io }) {
        seen.push(flags.force ? 'reminders --force' : 'reminders')
        io.line('Sent 3 reminders.')
    },
})

export const brokenReport = defineCommand({
    name: 'reports:broken',
    description: 'Fails.',
    run({ io }) {
        io.error('The report server is down.')
        return 3
    },
})
