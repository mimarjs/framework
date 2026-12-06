// The schedule's types: a job task takes the payload its job declares; a command task takes a command definition, not
// a name; frequencies chain, and a day of the week is a number from 0 to 6 or a name.
import { defineCommand } from '../../src/console/index.ts'
import { defineJob } from '../../src/queue/index.ts'
import { defineSchedule, type ScheduledTask } from '../../src/schedule/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'

const BuildSitemap = defineJob({ name: 'sitemap.build', handle(_payload: { full: boolean }) {} })
const Ping = defineJob({ name: 'ping', handle() {} })
const prune = defineCommand({ name: 'sessions:prune', description: 'Prunes.', run() {} })

defineSchedule((schedule) => {
    schedule.job(BuildSitemap, { full: true }).hourly()
    // @ts-expect-error the payload is required
    schedule.job(BuildSitemap)
    // @ts-expect-error full is a boolean
    schedule.job(BuildSitemap, { full: 'yes' })
    schedule.job(Ping)
    schedule.command(prune).daily()
    schedule.command(prune, { args: ['--days=30'] })
    // @ts-expect-error a command is its definition, not its name
    schedule.command('sessions:prune')
    schedule
        .call('refresh-rates', async () => {})
        .everyFiveMinutes()
        .withoutOverlapping({ expiresAfter: '10 minutes' })
    schedule.exec('pg_dump', ['--file', 'backup.sql']).dailyAt('03:00').environments('production')
    const task = schedule
        .call('report', () => {})
        .weeklyOn('monday', '08:00')
        .days(1, 'friday')
        .timezone('Europe/Paris')
    assertTrue<Equal<typeof task, ScheduledTask>>()
    // @ts-expect-error a day of the week is 0 to 6, or a name
    schedule.call('report', () => {}).days(7)
    // @ts-expect-error onFailure's hook gets the error, not a string to log
    schedule.call('report', () => {}).onFailure((error: string) => error)
})
