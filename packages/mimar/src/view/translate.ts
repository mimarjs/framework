// t(): translates a sentence through lang/<locale>.json, Laravel's JSON translation files. English text is the key, so
// a missing translation shows the English sentence.
import { config } from '../config/index.ts'
import { currentScope } from '../scope/index.ts'

export type Catalogue = Readonly<Record<string, string>>

function fill(text: string, replacements: Readonly<Record<string, string | number>>): string {
    let result = text
    for (const key of Object.keys(replacements).sort((a, b) => b.length - a.length)) {
        const value = String(replacements[key])
        const upper = key.toUpperCase()
        const capital = key[0]!.toUpperCase() + key.slice(1)
        result = result
            .replaceAll(`:${upper}`, value.toUpperCase())
            .replaceAll(`:${capital}`, value[0] === undefined ? value : value[0].toUpperCase() + value.slice(1))
            .replaceAll(`:${key}`, value)
    }
    return result
}

/** The application's translations, by locale. */
export class Translator {
    readonly #catalogues: ReadonlyMap<string, Catalogue>

    constructor(catalogues: ReadonlyMap<string, Catalogue>) {
        this.#catalogues = catalogues
    }

    translate(text: string, replacements: Readonly<Record<string, string | number>>, locale: string): string {
        const translated = this.#catalogues.get(locale)?.[text] ?? this.#catalogues.get(locale.split(/[-_]/)[0]!)?.[text] ?? text
        return fill(translated, replacements)
    }

    locales(): string[] {
        return [...this.#catalogues.keys()]
    }
}

/**
 * Translates `text` into the application's locale (APP_LOCALE), filling `:name` placeholders (`:Name` capitalizes,
 * `:NAME` upper-cases): `t('Welcome, :name!', { name: user.name })`.
 */
export function t(text: string, replacements: Readonly<Record<string, string | number>> = {}): string {
    const scope = currentScope()
    if (scope === undefined) return fill(text, replacements)
    return scope.app.resolve(Translator).translate(text, replacements, config().app.locale)
}
