// The duration and size literals the type accepts are the ones the parsers accept (see units.test.ts).
import type { DurationInput, SizeInput } from '../../src/support/units.ts'

const durations: DurationInput[] = ['500ms', '10s', '5m', '2h', '1d', '1w', '1.5h', '5 minutes', '1 minute', '3 days', '250 milliseconds']
const sizes: SizeInput[] = ['512b', '1kb', '2mb', '1gb', '1.5kb', 4096]

// @ts-expect-error — a bare number string is not a duration
const bare: DurationInput = '10'
// A space after the number is accepted, as `${number}` allows it; the parser accepts it too.
const spaced: DurationInput = '10 s'
// @ts-expect-error — unknown unit
const sec: DurationInput = '10sec'
// @ts-expect-error — words need a space
const glued: DurationInput = '5minutes'
// @ts-expect-error — not a number
const words: DurationInput = 'ten seconds'
// @ts-expect-error — unknown size unit
const tera: SizeInput = '2tb'
const spacedSize: SizeInput = '2 mb'

export { bare, durations, glued, sec, sizes, spaced, spacedSize, tera, words }
