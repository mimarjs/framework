export type Catalogue = Readonly<Record<string, string>>;
/** The application's translations, by locale. */
export declare class Translator {
    #private;
    constructor(catalogues: ReadonlyMap<string, Catalogue>);
    translate(text: string, replacements: Readonly<Record<string, string | number>>, locale: string): string;
    locales(): string[];
}
/**
 * Translates `text` into the application's locale (APP_LOCALE), filling `:name` placeholders (`:Name` capitalizes,
 * `:NAME` upper-cases): `t('Welcome, :name!', { name: user.name })`.
 */
export declare function t(text: string, replacements?: Readonly<Record<string, string | number>>): string;
