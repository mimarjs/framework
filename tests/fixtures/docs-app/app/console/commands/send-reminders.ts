import { defineCommand } from 'mimarjs/console'

/** The scheduling guide's command: reminders sent on weekday mornings. */
export const sendReminders = defineCommand({
    name: 'reminders:send',
    description: "Sends the day's reminders.",
    run({ io }) {
        io.line('Reminders sent.')
    },
})
