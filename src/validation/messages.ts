// The English message catalogue, worded like Laravel's. Placeholders: :attribute, :min, :max, :size, :other, :values,
// :value, :date, :format. Other locales are objects of the same shape.

export type Messages = Readonly<Record<string, string>>

export const english: Messages = Object.freeze({
    required: 'The :attribute field is required.',
    string: 'The :attribute field must be a string.',
    number: 'The :attribute field must be a number.',
    integer: 'The :attribute field must be an integer.',
    boolean: 'The :attribute field must be true or false.',
    array: 'The :attribute field must be a list.',
    object: 'The :attribute field must be a set of fields.',
    date: 'The :attribute field must be a valid date.',
    instant: 'The :attribute field must be a valid date and time with a time zone offset.',
    time: 'The :attribute field must be a valid time.',
    json: 'The :attribute field must be a valid JSON string.',
    file: 'The :attribute field must be a file.',
    enum: 'The selected :attribute is invalid.',
    literal: 'The selected :attribute is invalid.',
    in: 'The selected :attribute is invalid.',
    notIn: 'The selected :attribute is invalid.',
    'min.string': 'The :attribute field must be at least :min characters.',
    'max.string': 'The :attribute field must not be greater than :max characters.',
    'length.string': 'The :attribute field must be :size characters.',
    'min.number': 'The :attribute field must be at least :min.',
    'max.number': 'The :attribute field must not be greater than :max.',
    'between.number': 'The :attribute field must be between :min and :max.',
    'min.array': 'The :attribute field must have at least :min items.',
    'max.array': 'The :attribute field must not have more than :max items.',
    'length.array': 'The :attribute field must contain :size items.',
    'maxKeys.record': 'The :attribute field must not have more than :max entries.',
    'min.password': 'The :attribute field must be at least :min characters.',
    positive: 'The :attribute field must be greater than 0.',
    multipleOf: 'The :attribute field must be a multiple of :value.',
    digits: 'The :attribute field must be :size digits.',
    gt: 'The :attribute field must be greater than the :other field.',
    gte: 'The :attribute field must be greater than or equal to the :other field.',
    lt: 'The :attribute field must be less than the :other field.',
    lte: 'The :attribute field must be less than or equal to the :other field.',
    email: 'The :attribute field must be a valid email address.',
    url: 'The :attribute field must be a valid URL.',
    uuid: 'The :attribute field must be a valid UUID.',
    ulid: 'The :attribute field must be a valid ULID.',
    ip: 'The :attribute field must be a valid IP address.',
    alpha: 'The :attribute field must only contain letters.',
    alphaNum: 'The :attribute field must only contain letters and numbers.',
    alphaDash: 'The :attribute field must only contain letters, numbers, dashes, and underscores.',
    regex: 'The :attribute field format is invalid.',
    startsWith: 'The :attribute field must start with one of the following: :values.',
    endsWith: 'The :attribute field must end with one of the following: :values.',
    timezone: 'The :attribute field must be a valid timezone.',
    hexColor: 'The :attribute field must be a valid hexadecimal color.',
    confirmed: 'The :attribute field confirmation does not match.',
    same: 'The :attribute field must match :other.',
    different: 'The :attribute field and :other must be different.',
    accepted: 'The :attribute field must be accepted.',
    declined: 'The :attribute field must be declined.',
    after: 'The :attribute field must be a date after :date.',
    afterOrEqual: 'The :attribute field must be a date after or equal to :date.',
    before: 'The :attribute field must be a date before :date.',
    beforeOrEqual: 'The :attribute field must be a date before or equal to :date.',
    past: 'The :attribute field must be a date in the past.',
    future: 'The :attribute field must be a date in the future.',
    distinct: 'The :attribute field has a duplicate value.',
    'letters.password': 'The :attribute field must contain at least one letter.',
    'mixedCase.password': 'The :attribute field must contain at least one uppercase and one lowercase letter.',
    'numbers.password': 'The :attribute field must contain at least one number.',
    'symbols.password': 'The :attribute field must contain at least one symbol.',
    'maxSize.file': 'The :attribute field must not be greater than :max.',
    mimes: 'The :attribute field must be a file of type: :values.',
    extensions: 'The :attribute field must have one of the following extensions: :values.',
    image: 'The :attribute field must be an image.',
    dimensions: 'The :attribute field has invalid image dimensions.',
    prohibited: 'The :attribute field is prohibited.',
    unique: 'The :attribute has already been taken.',
    exists: 'The selected :attribute is invalid.',
    unauthorized: 'This action is unauthorized.',
    summary: ':message (and :count more error)',
    summaryPlural: ':message (and :count more errors)',
})

/** `publishedAt` → "published at", `tags.0` → "tags.0". */
export function attributeName(path: string): string {
    const last = path.split('.').at(-1) ?? path
    if (/^\d+$/.test(last)) return path.replace(/_/g, ' ')
    return path
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/_/g, ' ')
        .toLowerCase()
}

/** Fills the placeholders of a message. */
export function fill(template: string, values: Readonly<Record<string, unknown>>): string {
    return template.replace(/:([a-z]+)/g, (match, name: string) => (name in values ? String(values[name]) : match))
}
