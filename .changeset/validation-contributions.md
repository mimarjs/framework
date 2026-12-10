---
"mimarjs": patch
---

`app.validation()` in a service provider's `register()`, for what packages and applications add to validation:

- **Rules by name.** `app.validation().rule('vatNumber', { message: 'The :attribute field must be a VAT number.', passes: (value) => … })` registers a check, and `v.string().rule('vatNumber')` applies it to a field. The name is declared in `CustomRules` (`declare module 'mimarjs/validation' { interface CustomRules { vatNumber: string } }`), so `rule()` compiles only for declared names, on rules of the value each checks. The rule fails with its message, which `.message({ vatNumber: … })`, an input's `.messages()` and the messages of other languages can change. A later rule of the same name replaces the earlier one. A name no provider registered fails when the rule runs (`E_UNKNOWN_RULE`); a name of a built-in rule, or a rule without a message or a check, stops startup (`E_INVALID_RULE`).
- **Messages in other languages.** `app.validation().messages('fr', { required: 'Le champ :attribute est obligatoire.' })` registers messages by rule name, chosen by `APP_LOCALE` (`fr-CA` falls back to `fr`, then to English, key by key). They cover the summary of a failure's message (`summary`, `summaryPlural`) and a refused sender's 403 (`unauthorized`). Messages for `en` change the built-in English wording.
- **Password defaults.** `app.validation().passwords(() => v.password().min(12).mixedCase())` sets what `v.password()` checks instead of 8 characters. A rule that sets its own `min`, `letters`, `mixedCase`, `numbers` or `symbols` checks only that, so a sign-in form's `v.password().min(1)` still takes a password chosen under older defaults. Defaults that are not a password rule stop startup (`E_INVALID_PASSWORD_DEFAULTS`).

Upgrading: nothing to change. A package that exports rules made with `check()` can register them by name instead, so applications can translate and replace their messages.
