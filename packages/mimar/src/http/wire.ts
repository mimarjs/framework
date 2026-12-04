// toWire: the one serializer for `json()` responses and Inertia props. The type-level `Wire<T>` in `mimar/client`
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

/**
 * Converts a value to what JSON.stringify will send:
 * - `Temporal.Instant` → ISO 8601 string; `PlainDate` → `YYYY-MM-DD`; other Temporal values → their ISO string
 * - `bigint` → string; `undefined` keys dropped; functions dropped
 * - objects with `[toWireSymbol]()` or `toJSON()` use it
 * - `Password` is refused, naming where it was
 */
export function toWire(value: unknown, path = ''): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number') return Number.isFinite(value) ? value : null
    if (typeof value === 'bigint') return value.toString()
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined
    if (value instanceof Password) {
        throw new MimarError(
            'E_PASSWORD_ON_WIRE',
            `A Password was about to be sent to the client at ${at(path)}. Remove it from the response.`,
        )
    }
    if (typeof value !== 'object') return undefined
    if (toWireSymbol in value && typeof (value as WireSerializable)[toWireSymbol] === 'function') {
        return toWire((value as WireSerializable)[toWireSymbol](), path)
    }
    if (
        value instanceof Temporal.Instant ||
        value instanceof Temporal.PlainDate ||
        value instanceof Temporal.PlainTime ||
        value instanceof Temporal.PlainDateTime ||
        value instanceof Temporal.ZonedDateTime ||
        value instanceof Temporal.Duration
    ) {
        return value.toString()
    }
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64')
    if (value instanceof Map) return toWire(Object.fromEntries(value), path)
    if (value instanceof Set) return toWire([...value], path)
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return toWire((value as { toJSON(): unknown }).toJSON(), path)
    if (Array.isArray(value)) return value.map((item, index) => toWire(item, `${path}[${index}]`) ?? null)
    const result: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
        const converted = toWire(inner, path === '' ? key : `${path}.${key}`)
        if (converted !== undefined) result[key] = converted
    }
    return result
}
