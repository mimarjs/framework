/** Objects that decide their own wire form (model instances implement it to drop hidden columns and methods). */
export declare const toWireSymbol: unique symbol;
export interface WireSerializable {
    [toWireSymbol](): unknown;
}
/**
 * Converts a value to what JSON.stringify will send:
 * - `Temporal.Instant` → ISO 8601 string; `PlainDate` → `YYYY-MM-DD`; other Temporal values → their ISO string
 * - `bigint` → string; `Uint8Array` → base64 string; `Float32Array` (a vector column) → array of numbers
 * - `undefined` keys dropped; functions dropped
 * - objects with `[toWireSymbol]()` or `toJSON()` use it
 * - `Password` is refused, naming where it was
 */
export declare function toWire(value: unknown, path?: string): unknown;
