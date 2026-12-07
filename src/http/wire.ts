// toWire: the one serializer for `json()` responses and Inertia props. The type-level `Wire<T>` in `mimarjs/client`
// describes the same rules, and both are tested against one table.
import { MimarError } from '../errors/index.ts'
import { Password } from '../hash/index.ts'

/** Objects that decide their own wire form (model instances implement it to drop hidden columns and methods). */
export const toWireSymbol = Symbol.for('mimar.toWire')

export interface WireSerializable {
    [toWireSymbol](): unknown
}

/**
 * Objects whose wire form is some of their own properties, each converted like any other value: model rows, which leave
 * their hidden columns out. The walk reads those properties directly, so a row's values are walked once.
 */
const wireKeysSymbol = Symbol.for('mimar.wireKeys')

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

/**
 * The wire form of a value. Every response goes through it, so it keeps no path (`locate` finds one when needed), and
 * it tests for the common values first: text, numbers, instants, arrays, rows.
 */
function walk(value: unknown): unknown {
    switch (typeof value) {
        case 'string':
        case 'boolean':
            return value
        case 'number':
            return Number.isFinite(value) ? value : null
        case 'bigint':
            return value.toString()
        case 'object':
            break
        default:
            return undefined
    }
    if (value === null) return null
    if (value instanceof Temporal.Instant) return value.toString()
    if (Array.isArray(value) && (value as { toJSON?: unknown }).toJSON === undefined) {
        const items = new Array<unknown>(value.length)
        for (let index = 0; index < value.length; index++) items[index] = walk(value[index]) ?? null
        return items
    }
    if (value instanceof Password) throw new PasswordFound()
    const wireKeys = (value as { [wireKeysSymbol]?: () => readonly string[] })[wireKeysSymbol]
    if (typeof wireKeys === 'function') return walkKeys(value, wireKeys.call(value))
    if (toWireSymbol in value && typeof (value as WireSerializable)[toWireSymbol] === 'function') {
        return walk((value as WireSerializable)[toWireSymbol]())
    }
    if (isTemporal(value)) return (value as Temporal.Instant).toString()
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64')
    if (value instanceof Float32Array) return walk(Array.from(value))
    if (value instanceof Map) return walk(Object.fromEntries(value))
    if (value instanceof Set) return walk([...value])
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return walk((value as { toJSON(): unknown }).toJSON())
    if (Array.isArray(value)) return walk(Array.from(value))
    return walkKeys(value, Object.keys(value))
}

/** An object of the given properties, each converted; those that convert to nothing are left out. */
function walkKeys(value: object, keys: readonly string[]): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    for (const key of keys) {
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
