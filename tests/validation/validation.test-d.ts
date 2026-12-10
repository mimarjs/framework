// Type proofs ported from the validation spike: inferred outputs, mandatory authorization, passwords, `fills`.
import type { Password } from '../../src/hash/index.ts'
import type { HttpRequest } from '../../src/http/index.ts'
import { column, Model } from '../../src/model/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'
import { anyone, authenticated, input } from '../../src/validation/input.ts'
import type { ValidationRegistrar } from '../../src/validation/registry.ts'
import { type Output, v } from '../../src/validation/rules.ts'

const StorePost = input({
    title: v.string().required().max(255),
    body: v.string().max(10_000),
    tags: v.array(v.string().required()).required(),
    status: v.enum(['draft', 'published']).required(),
    meta: v.object({ canonical: v.string().url(), priority: v.number().integer().required() }),
    publishOn: v.date(),
}).authorize(authenticated)

const UpdatePost = input({
    title: v.string().required().max(255).sometimes(),
    body: v.string().sometimes(),
}).authorize(anyone)

const Register = input({
    name: v.string().required(),
    password: v.password().required().confirmed(),
    terms: v.boolean().required().accepted(),
}).authorize(anyone)

const Unauthorized = input({ title: v.string().required() })

export async function handlers(request: HttpRequest) {
    const post = await request.validate(StorePost)
    assertTrue<
        Equal<
            typeof post,
            {
                title: string
                body: string | null
                tags: string[]
                status: 'draft' | 'published'
                meta: { canonical: string | null; priority: number } | null
                publishOn: Temporal.PlainDate | null
            }
        >
    >()

    const patch = await request.validate(UpdatePost)
    assertTrue<Equal<typeof patch, { title?: string; body?: string | null }>>()

    const registration = await request.validate(Register)
    assertTrue<Equal<typeof registration.password, Password>>()
    // @ts-expect-error — a Password is not a string
    const text: string = registration.password

    // @ts-expect-error — an input that does not say who may send it cannot be validated
    await request.validate(Unauthorized)

    const query = await request.query({ page: v.number().integer().min(1), search: v.string() })
    assertTrue<Equal<typeof query, { page: number | null; search: string | null }>>()
    return text
}

assertTrue<Equal<Output<{ a: ReturnType<typeof v.string> }>, { a: string | null }>>()

// `fills` ties keys and types to a model's columns
declare const Post: { readonly table: 'posts'; readonly columns: { title: string; votes: number } }
input({ fills: Post }, { title: v.string().required(), votes: v.number() })
// @ts-expect-error — `isAdmin` is not a column of Post
input({ fills: Post }, { title: v.string(), isAdmin: v.boolean() })

// rules offer only their own kind's methods
v.number().integer()
// @ts-expect-error — numbers have no email rule
v.number().email()

// database rules name the model's columns, and their constraints get the model's query
class Member extends Model('members', { id: column.id(), email: column.string(), teamId: column.foreignId() }) {}
declare const member: Member
const unique = v
    .string()
    .required()
    .unique(Member, 'email', { ignore: member, where: (query) => query.where('teamId', 1) })
assertTrue<Equal<Output<{ email: typeof unique }>, { email: string }>>()
v.string().unique(Member, 'email', { ignore: 5 })
v.number().exists(Member)
v.number()
    .exists(Member, 'teamId', (query) => query.where('email', 'a@example.com'))
    .sometimes()
// @ts-expect-error — not a column of Member
v.string().unique(Member, 'mail')
// @ts-expect-error — unique() names the column
v.string().unique(Member)
// @ts-expect-error — the constraint's query is Member's: no title column
v.number().exists(Member, 'id', (query) => query.where('title', 'x'))
// @ts-expect-error — booleans are not looked up
v.boolean().exists(Member)

// rules by name: only the names providers declared in CustomRules (vatNumber: string, evenNumber: number and
// notPassword: Password are declared by registry.test.ts), and only on rules of the value each one checks
v.string().required().rule('vatNumber').max(20)
v.number().rule('evenNumber')
v.password().rule('notPassword')
// @ts-expect-error — no provider declared a rule of that name
v.string().rule('postcode')
// @ts-expect-error — vatNumber checks strings, not numbers
v.number().rule('vatNumber')
declare const registrar: ValidationRegistrar
registrar
    .rule('vatNumber', {
        message: 'The :attribute field must be a VAT number.',
        passes: (value) => {
            assertTrue<Equal<typeof value, string>>()
            return value.length > 8
        },
    })
    .messages('fr', { vatNumber: 'Le champ :attribute doit être un numéro de TVA.' })
    .passwords(() => v.password().min(12).mixedCase())
// @ts-expect-error — a rule's check takes the value its declaration names
registrar.rule('evenNumber', { message: 'Even.', passes: (value: string) => value === '' })
// @ts-expect-error — the defaults are a password rule
registrar.passwords(() => v.string().min(12))
