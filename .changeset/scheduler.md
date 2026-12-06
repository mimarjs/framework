---
"mimarjs": patch
---

Add the scheduler. `defineSchedule((schedule) => { … })` in `app/console/schedule.ts` is found at startup. A task runs a command (`schedule.command(definition, { args })`), dispatches a job (`schedule.job(Job, payload)`), calls a function (`schedule.call(name, fn)`) or runs a program without a shell (`schedule.exec(file, args)`).

- **Frequencies:** the Laravel set, from `everyMinute()` to `yearly()` and `cron('*/5 * * * *')`, and `everySecond()`, `everyTenSeconds()` and `everyThirtySeconds()`.
- **Constraints:** `weekdays()`, `weekends()`, `days()`, `between()`, `unlessBetween()`, `when()`, `skip()`, `environments()` and `timezone()`.
- **Protection:** `withoutOverlapping()` and `onOneServer()` take cache locks.
- **Hooks:** `before`, `after`, `onSuccess`, `onFailure`, `pingBefore` and `thenPing`.
- **Commands:** `schedule:run`, which cron calls every minute; `schedule:work`; `schedule:list`, with each task's next run; and `schedule:test <name>`.

Expressions are read by an in-house cron matcher in each task's time zone. On a day when the clock goes forward, a task at set hours whose time is skipped runs at the first minute after the gap. On a day when the clock goes back, it runs once. `app.runSchedule(at)` runs what is due at an instant, for tests.
