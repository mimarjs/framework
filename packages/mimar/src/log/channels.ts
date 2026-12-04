// The built-in log channels.
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { Clock } from '../support/index.ts'
import type { LogChannel } from './record.ts'

/** Writes each line synchronously to a file descriptor, so no line is lost if the process dies right after. */
export class StreamChannel implements LogChannel {
    readonly #descriptor: number

    constructor(descriptor: 1 | 2) {
        this.#descriptor = descriptor
    }

    write(_record: unknown, formatted: string): void {
        writeSync(this.#descriptor, formatted)
    }
}

/** Drops everything. */
export class NullChannel implements LogChannel {
    write(): void {}
}

/**
 * One file per day in `directory` (`mimar-2026-12-04.log`, dated in UTC by the application clock). Lines are buffered and
 * flushed every second, when the buffer passes 64 KB, on rotation and on shutdown. Files older than `days` are removed when
 * a new day starts.
 */
export class DailyChannel implements LogChannel {
    readonly #directory: string
    readonly #days: number
    readonly #clock: Clock
    #date = ''
    #buffer: string[] = []
    #size = 0
    #timer: NodeJS.Timeout | undefined

    constructor(directory: string, days: number, clock: Clock) {
        this.#directory = directory
        this.#days = days
        this.#clock = clock
    }

    write(_record: unknown, formatted: string): void {
        const date = this.#clock.now().toString().slice(0, 10)
        if (date !== this.#date) {
            this.#flushSync()
            this.#date = date
            this.#prune(date)
        }
        this.#buffer.push(formatted)
        this.#size += formatted.length
        if (this.#size > 64 * 1024) this.#flushSync()
        else this.#timer ??= setTimeout(() => this.#flushSync(), 1000).unref()
    }

    async flush(): Promise<void> {
        this.#flushSync()
    }

    async close(): Promise<void> {
        this.#flushSync()
    }

    /** The file the current day's lines go to. */
    path(date = this.#date): string {
        return join(this.#directory, `mimar-${date}.log`)
    }

    #flushSync(): void {
        if (this.#timer) clearTimeout(this.#timer)
        this.#timer = undefined
        if (this.#buffer.length === 0) return
        mkdirSync(this.#directory, { recursive: true })
        const descriptor = openSync(this.path(), 'a')
        try {
            writeSync(descriptor, this.#buffer.join(''))
        } finally {
            closeSync(descriptor)
        }
        this.#buffer = []
        this.#size = 0
    }

    #prune(today: string): void {
        let names: string[]
        try {
            names = readdirSync(this.#directory)
        } catch {
            return
        }
        const oldest = Temporal.PlainDate.from(today)
            .subtract({ days: this.#days - 1 })
            .toString()
        for (const name of names) {
            const match = /^mimar-(\d{4}-\d{2}-\d{2})\.log$/.exec(name)
            if (match && match[1]! < oldest) rmSync(join(this.#directory, name), { force: true })
        }
    }
}
