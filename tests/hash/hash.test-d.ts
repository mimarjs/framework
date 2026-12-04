import { assertType } from '../../src/support/index.ts'
import { type PasswordHash, Password } from '../../src/hash/hash.ts'

declare const hashed: PasswordHash

assertType<string>(hashed)
// @ts-expect-error — a plain string is not a PasswordHash
const fromString: PasswordHash = '$argon2id$...'
// @ts-expect-error — a Password is not a string
const asText: string = new Password('x')
assertType<string>(new Password('x').expose())

export { asText, fromString }
