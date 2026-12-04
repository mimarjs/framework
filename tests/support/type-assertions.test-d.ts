// biome-ignore-all lint/suspicious/noExplicitAny: one test is about `any`
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'

assertTrue<Equal<string, string>>()
assertTrue<Equal<{ a: 1 }, { a: 1 }>>()
// @ts-expect-error — different types are not equal
assertTrue<Equal<string, number>>()
// @ts-expect-error — `any` is not equal to a specific type
assertTrue<Equal<any, string>>()
// @ts-expect-error — an optional property is not the same as a required one
assertTrue<Equal<{ a?: 1 }, { a: 1 }>>()

assertType<string>('text')
// @ts-expect-error — a number is not a string
assertType<string>(42)
