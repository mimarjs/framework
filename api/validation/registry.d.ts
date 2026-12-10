import { type Messages } from './messages.ts';
import { type AnyRule, type PasswordRule } from './rules.ts';
/**
 * The rules providers add by name, with the type of value each one checks. A provider that registers a rule declares
 * it here, so that `.rule(name)` compiles on rules of that value:
 * `declare module 'mimarjs/validation' { interface CustomRules { vatNumber: string } }`.
 */
export interface CustomRules {
}
/** The name of a rule a provider declared in `CustomRules`. */
export type CustomRuleName = keyof CustomRules & string;
/** A rule a provider registers by name: its message in English, and the check. */
export interface CustomRule<T> {
    /** The message in English, with `:attribute` for the field: `'The :attribute field must be a VAT number.'`. */
    readonly message: string;
    /** Whether the value passes. It runs on a present value only, once the field is read as its type. May be async. */
    passes(value: T): boolean | Promise<boolean>;
}
/** What `app.validation()` gives a provider's `register()`. Each method returns the registrar, so calls chain. */
export interface ValidationRegistrar {
    /**
     * A rule by name, which `.rule(name)` applies to a field: `app.validation().rule('vatNumber', { message, passes })`.
     * A later rule of the same name replaces it, so the application's provider can replace a package's.
     */
    rule<N extends CustomRuleName>(name: N, rule: CustomRule<CustomRules[N]>): ValidationRegistrar;
    /**
     * Messages in a language, by rule name, used when APP_LOCALE is that language: `app.validation().messages('fr', fr)`.
     * Missing ones fall back to English. Messages for `en` change the built-in English wording.
     */
    messages(locale: string, messages: Messages): ValidationRegistrar;
    /**
     * The password rule `v.password()` checks, instead of at least 8 characters:
     * `app.validation().passwords(() => v.password().min(12).mixedCase())`. The function runs once, when the provider
     * registers, with the configuration final. A rule that sets its own `min`, `letters`, `mixedCase`, `numbers` or `symbols` keeps them
     * instead, so a sign-in form's `v.password().min(1)` never refuses a password chosen under older defaults.
     */
    passwords(defaults: () => PasswordRule<boolean, boolean>): ValidationRegistrar;
}
/**
 * What an application's providers registered for validation: rules by name, messages by locale and the password
 * defaults. The application makes one at startup; rules find it in the current scope. An application rarely needs it.
 */
export declare class ValidationRegistry implements ValidationRegistrar {
    #private;
    /** `locale` is the application's (APP_LOCALE): its messages are the ones rules fail with. */
    constructor(locale: string);
    rule<N extends CustomRuleName>(name: N, rule: CustomRule<CustomRules[N]>): this;
    messages(locale: string, messages: Messages): this;
    passwords(defaults: () => PasswordRule<boolean, boolean>): this;
    /**
     * The messages rules fail with, in the application's locale: the ones registered for it, then for its language
     * (`fr` for `fr-CA`), then for `en`, then each rule's own, then the built-in English.
     */
    catalogue(): Messages;
    /** The rule registered under `name`, if any. */
    findRule(name: string): CustomRule<never> | undefined;
    /** The names of the registered rules. */
    ruleNames(): string[];
    /** The password rule `v.password()` checks, or null for the built-in at least 8 characters. */
    passwordDefaults(): AnyRule | null;
}
/** The current application's registry, or null outside an application (a script, or a scope without one). */
export declare function currentRegistry(): ValidationRegistry | null;
