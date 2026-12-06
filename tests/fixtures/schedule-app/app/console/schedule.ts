import { defineSchedule } from 'mimarjs/schedule'
import { seen } from '../../seen.ts'
import { BuildSitemap } from '../jobs/sitemap.ts'
import { sendReminders } from './commands/reminders.ts'

export const schedule = defineSchedule((schedule) => {
    schedule
        .command(sendReminders, { args: ['--force'] })
        .weekdays()
        .dailyAt('08:00')
        .timezone('Europe/Paris')
    schedule.job(BuildSitemap, { full: true }).hourly()
    schedule.call('heartbeat', () => void seen.push('heartbeat')).everyFifteenMinutes()
})
