// toWire: the one serializer for `json()` responses and Inertia props. The type-level `Wire<T>` in `mimarjs/client`
// describes the same rules, and both are tested against one table.
import { MimarError } from '../errors/index.ts'
import { Password } from '../hash/index.ts'

/** Objects that decide their own wire form (model instances implement it to drop hidden columns and methods). */
export const toWireSymbol = Symbol.for('mimar.toWire')

export interface WireSerializable {
    [toWireSymbol](): unknown
}

function at(path: string): string {
    return path === '' ? 'the response' : `\`${path}\``
}

/** Thrown inside the walk when it meets a Password; toWire then finds where it was, for the message. */
class PasswordFound extends Error {}

/**
 * Converts a value to what JSON.stringify will send:
 * - `Temporal.Instant` → ISO 8601 string; `PlainDate` → `YYYY-MM-DD`; other Temporal values → their ISO string
 * - `bigint` → string; `Uint8Array` → base64 string; `Float32Array` (a vector column) → array of numbers
 * - `undefined` keys dropped; functions dropped
 * - objects with `[toWireSymbol]()` or `toJSON()` use it
 * - `Password` is refused, naming where it was
 */
export function toWire(value: unknown, path = ''): unknown {
    try {
        return walk(value)
    } catch (error) {
        if (!(error instanceof PasswordFound)) throw error
        throw new MimarError(
            'E_PASSWORD_ON_WIRE',
            `A Password was about to be sent to the client at ${at(locate(value, path) ?? path)}. Remove it from the response.`,
        )
    }
}

/** The wire form of a value. Every response goes through it, so it keeps no path: `locate` finds one when needed. */
function walk(value: unknown): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number') return Number.isFinite(value) ? value : null
    if (typeof value === 'bigint') return value.toString()
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined
    if (typeof value !== 'object') return undefined
    if (value instanceof Password) throw new PasswordFound()
    if (toWireSymbol in value && typeof (value as WireSerializable)[toWireSymbol] === 'function') {
        return walk((value as WireSerializable)[toWireSymbol]())
    }
    if (isTemporal(value)) return (value as Temporal.Instant).toString()
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64')
    if (value instanceof Float32Array) return walk(Array.from(value))
    if (value instanceof Map) return walk(Object.fromEntries(value))
    if (value instanceof Set) return walk([...value])
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return walk((value as { toJSON(): unknown }).toJSON())
    if (Array.isArray(value)) {
        const items = new Array<unknown>(value.length)
        for (let index = 0; index < value.length; index++) items[index] = walk(value[index]) ?? null
        return items
    }
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(value)) {
        const converted = walk((value as Record<string, unknown>)[key])
        if (converted !== undefined) result[key] = converted
    }
    return result
}

function isTemporal(value: object): boolean {
    return (
        value instanceof Temporal.Instant ||
        value instanceof Temporal.PlainDate ||
        value instanceof Temporal.PlainTime ||
        value instanceof Temporal.PlainDateTime ||
        value instanceof Temporal.ZonedDateTime ||
        value instanceof Temporal.Duration
    )
}

/** Where the walk meets a Password, following the walk's own steps: `posts[0].author.password`. */
function locate(value: unknown, path: string): string | undefined {
    if (value === null || typeof value !== 'object') return undefined
    if (value instanceof Password) return path
    if (toWireSymbol in value && typeof (value as WireSerializable)[toWireSymbol] === 'function') {
        return locate((value as WireSerializable)[toWireSymbol](), path)
    }
    if (isTemporal(value) || value instanceof Uint8Array || value instanceof Float32Array) return undefined
    if (value instanceof Map) return locate(Object.fromEntries(value), path)
    if (value instanceof Set) return locate([...value], path)
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return locate((value as { toJSON(): unknown }).toJSON(), path)
    if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index++) {
            const found = locate(value[index], `${path}[${index}]`)
            if (found !== undefined) return found
        }
        return undefined
    }
    for (const [key, inner] of Object.entries(value)) {
        const found = locate(inner, path === '' ? key : `${path}.${key}`)
        if (found !== undefined) return found
    }
    return undefined
}
