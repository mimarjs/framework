// The grammars for durations and sizes. The types and the parsers accept exactly the same strings, so a literal
// that compiles also parses, and a value read from the environment is checked by the same rules.

export type DurationUnit = 'ms' | 's' | 'm' | 'h' | 'd' | 'w'
export type DurationWord = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week'

/** A span of time: `'500ms'`, `'10s'`, `'5m'`, `'2h'`, `'1d'`, `'5 minutes'`, `'1 hour'`, or a `Temporal.Duration`. */
export type DurationInput = Temporal.Duration | `${number}${DurationUnit}` | `${number} ${DurationWord}` | `${number} ${DurationWord}s`

export type SizeUnit = 'b' | 'kb' | 'mb' | 'gb'

/** A size in bytes: `'512kb'`, `'2mb'`, `'1gb'`, or a number of bytes. Units are powers of 1,024. */
export type SizeInput = number | `${number}${SizeUnit}`

const millisecondsPer: Record<DurationUnit, number> = {
    ms: 1,
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000,
}
const wordUnits: Record<DurationWord, DurationUnit> = { millisecond: 'ms', second: 's', minute: 'm', hour: 'h', day: 'd', week: 'w' }
const bytesPer: Record<SizeUnit, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }

// TypeScript's `${number}` accepts any string that converts to a finite number, surrounding spaces included, so the
// parsers do the same; they add one rule the type cannot express: no negative amounts.
function amount(text: string): number | null {
    if (text.trim() === '') return null
    const value = Number(text)
    return Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * Reads a duration string as milliseconds, or returns `null` when it is not one. Days and weeks are exact multiples
 * of 24 hours, never calendar days.
 */
export function parseDurationMilliseconds(text: string): number | null {
    const words = /^(.+) (millisecond|second|minute|hour|day|week)s?$/.exec(text)
    if (words) {
        const value = amount(words[1]!)
        if (value !== null) return value * millisecondsPer[wordUnits[words[2] as DurationWord]]
    }
    const compact = /^(.+?)(ms|s|m|h|d|w)$/.exec(text)
    if (compact) {
        const value = amount(compact[1]!)
        return value === null ? null : value * millisecondsPer[compact[2] as DurationUnit]
    }
    return null
}

/** Reads a size string as a number of bytes, or returns `null` when it is not one. */
export function parseSizeBytes(text: string): number | null {
    const match = /^(.+?)(kb|mb|gb|b)$/i.exec(text)
    if (!match) {
        const bare = amount(text)
        return bare !== null && Number.isInteger(bare) ? bare : null
    }
    const value = amount(match[1]!)
    return value === null ? null : Math.round(value * bytesPer[match[2]!.toLowerCase() as SizeUnit])
}

/** Converts milliseconds to a `Temporal.Duration` balanced up to hours (no days, so no calendar is involved). */
export function millisecondsToDuration(milliseconds: number): Temporal.Duration {
    const whole = Math.round(milliseconds * 1000) // microsecond precision
    return Temporal.Duration.from({ microseconds: whole }).round({ largestUnit: 'hour' })
}
