// What providers add to validation: rules by name, messages in other languages, and the password defaults. A provider
// registers them with app.validation() in its register(); the application keeps them in one ValidationRegistry, and
// rules read it from the current scope when they run.
import { BindingNotFoundError } from '../container/index.ts'
import { MimarError } from '../errors/index.ts'
import { currentScope } from '../scope/index.ts'
import { english, type Messages } from './messages.ts'
import { type AnyRule, type PasswordRule, RuleImpl } from './rules.ts'

/**
 * The rules providers add by name, with the type of value each one checks. A provider that registers a rule declares
 * it here, so that `.rule(name)` compiles on rules of that value:
 * `declare module 'mimarjs/validation' { interface CustomRules { vatNumber: string } }`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: providers augment it.
export interface CustomRules {}

/** The name of a rule a provider declared in `CustomRules`. */
export type CustomRuleName = keyof CustomRules & string

/** A rule a provider registers by name: its message in English, and the check. */
export interface CustomRule<T> {
    /** The message in English, with `:attribute` for the field: `'The :attribute field must be a VAT number.'`. */
    readonly message: string
    /** Whether the value passes. It runs on a present value only, once the field is read as its type. May be async. */
    passes(value: T): boolean | Promise<boolean>
}

/** What `app.validation()` gives a provider's `register()`. Each method returns the registrar, so calls chain. */
export interface ValidationRegistrar {
    /**
     * A rule by name, which `.rule(name)` applies to a field: `app.validation().rule('vatNumber', { message, passes })`.
     * A later rule of the same name replaces it, so the application's provider can replace a package's.
     */
    rule<N extends CustomRuleName>(name: N, rule: CustomRule<CustomRules[N]>): ValidationRegistrar
    /**
     * Messages in a language, by rule name, used when APP_LOCALE is that language: `app.validation().messages('fr', fr)`.
     * Missing ones fall back to English. Messages for `en` change the built-in English wording.
     */
    messages(locale: string, messages: Messages): ValidationRegistrar
    /**
     * The password rule `v.password()` checks, instead of at least 8 characters:
     * `app.validation().passwords(() => v.password().min(12).mixedCase())`. The function runs once, when the provider
     * registers, with the configuration final. A rule that sets its own `min`, `letters`, `mixedCase`, `numbers` or `symbols` keeps them
     * instead, so a sign-in form's `v.password().min(1)` never refuses a password chosen under older defaults.
     */
    passwords(defaults: () => PasswordRule<boolean, boolean>): ValidationRegistrar
}

/** Names a rule may not take: the built-in rules', whose messages it would replace. */
const builtIn: readonly string[] = Object.freeze([...Object.keys(english).map((key) => key.split('.')[0]!), 'custom'])

/**
 * What an application's providers registered for validation: rules by name, messages by locale and the password
 * defaults. The application makes one at startup; rules find it in the current scope. An application rarely needs it.
 */
export class ValidationRegistry implements ValidationRegistrar {
    readonly #locale: string
    readonly #rules = new Map<string, CustomRule<never>>()
    readonly #messages = new Map<string, Readonly<Record<string, string>>>()
    #passwords: AnyRule | null = null
    #catalogue: Messages | null = null

    /** `locale` is the application's (APP_LOCALE): its messages are the ones rules fail with. */
    constructor(locale: string) {
        this.#locale = locale
    }

    rule<N extends CustomRuleName>(name: N, rule: CustomRule<CustomRules[N]>): this {
        this.#open('rule')
        if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(name) || builtIn.includes(name)) {
            throw new MimarError(
                'E_INVALID_RULE',
                `app.validation().rule() needs a name of letters and digits that no built-in rule has${typeof name === 'string' ? `, not "${name}"` : ''}: app.validation().rule('vatNumber', { message, passes }).`,
            )
        }
        // Checked here, since a provider written in JavaScript has no compiler to catch a missing part.
        const value = rule as unknown as Partial<CustomRule<never>> | null | undefined
        if (typeof value?.passes !== 'function' || typeof value.message !== 'string' || value.message.trim() === '') {
            throw new MimarError(
                'E_INVALID_RULE',
                `app.validation().rule('${name}') needs a message and a check: { message: 'The :attribute field must be …', passes: (value) => … }.`,
            )
        }
        this.#rules.set(name, Object.freeze({ message: value.message, passes: value.passes.bind(value) }))
        return this
    }

    messages(locale: string, messages: Messages): this {
        this.#open('messages')
        const valid =
            messages !== null &&
            typeof messages === 'object' &&
            !Array.isArray(messages) &&
            Object.values(messages).every((message) => typeof message === 'string')
        if (typeof locale !== 'string' || locale.trim() === '' || !valid) {
            throw new MimarError(
                'E_INVALID_MESSAGES',
                "app.validation().messages() takes a locale and texts by rule name: app.validation().messages('fr', { required: 'Le champ :attribute est obligatoire.' }).",
            )
        }
        this.#messages.set(locale, Object.freeze({ ...this.#messages.get(locale), ...messages }))
        return this
    }

    passwords(defaults: () => PasswordRule<boolean, boolean>): this {
        this.#open('passwords')
        const given = typeof defaults === 'function'
        const rule: unknown = given ? defaults() : defaults
        if (!given || !(rule instanceof RuleImpl) || rule.state.kind !== 'password') {
            throw new MimarError(
                'E_INVALID_PASSWORD_DEFAULTS',
                `app.validation().passwords() takes a function that returns a password rule: app.validation().passwords(() => v.password().min(12).mixedCase()). ${given ? 'It returned' : 'It was given'} ${describe(rule)}.`,
            )
        }
        this.#passwords = rule as unknown as AnyRule
        return this
    }

    /**
     * The messages rules fail with, in the application's locale: the ones registered for it, then for its language
     * (`fr` for `fr-CA`), then for `en`, then each rule's own, then the built-in English.
     */
    catalogue(): Messages {
        if (this.#catalogue !== null) return this.#catalogue
        const language = this.#locale.split(/[-_]/)[0]!
        const own = Object.fromEntries([...this.#rules].map(([name, rule]) => [name, rule.message]))
        this.#catalogue = Object.freeze({
            ...english,
            ...own,
            ...this.#messages.get('en'),
            ...(language === 'en' ? {} : this.#messages.get(language)),
            ...(this.#locale === language ? {} : this.#messages.get(this.#locale)),
        })
        return this.#catalogue
    }

    /** The rule registered under `name`, if any. */
    findRule(name: string): CustomRule<never> | undefined {
        return this.#rules.get(name)
    }

    /** The names of the registered rules. */
    ruleNames(): string[] {
        return [...this.#rules.keys()].sort()
    }

    /** The password rule `v.password()` checks, or null for the built-in at least 8 characters. */
    passwordDefaults(): AnyRule | null {
        return this.#passwords
    }

    #open(method: string): void {
        if (this.#catalogue !== null) {
            throw new MimarError(
                'E_VALIDATION_REGISTERED',
                `app.validation().${method}() was called after validation began. Call it in a service provider's register().`,
            )
        }
    }
}

function describe(value: unknown): string {
    if (value instanceof RuleImpl) return `a ${value.state.kind} rule`
    if (value === null) return 'null'
    return typeof value === 'object' ? 'an object' : typeof value
}

/** The current application's registry, or null outside an application (a script, or a scope without one). */
export function currentRegistry(): ValidationRegistry | null {
    const app = currentScope()?.app
    if (app === undefined) return null
    try {
        return app.resolve(ValidationRegistry)
    } catch (error) {
        if (error instanceof BindingNotFoundError) return null
        throw error
    }
}
