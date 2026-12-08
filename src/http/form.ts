// Form bodies: application/x-www-form-urlencoded with Laravel's bracket notation. `tags[]=a&tags[]=b` is a list,
// `meta[title]=x` an object, `items[0][name]=x` a list of objects. Objects have no prototype, so `constructor` and
// `prototype` are keys like any other; `__proto__`, which code that copies the values may still treat as the prototype, is refused.
import { HttpError } from '../errors/index.ts'

const forbidden: readonly string[] = ['__proto__']

type Container = Record<string, unknown> | unknown[]

function keysOf(name: string): string[] | null {
    const match = /^([^[\]]+)((?:\[[^[\]]*\])*)$/.exec(name)
    if (match === null) return null
    const rest = [...match[2]!.matchAll(/\[([^[\]]*)\]/g)].map((part) => part[1]!)
    return [match[1]!, ...rest]
}

/** Parses a form body into nested objects and lists, within `maxFields` and `maxDepth`. */
export function parseForm(body: string, options: { maxFields: number; maxDepth: number }): Record<string, unknown> {
    return buildForm([...new URLSearchParams(body)], options)
}

/** Builds nested objects and lists from named values: `tags[]`, `meta[title]`, `items[0][name]`. */
export function buildForm(
    entries: Iterable<readonly [string, unknown]>,
    options: { maxFields: number; maxDepth: number },
): Record<string, unknown> {
    const root: Record<string, unknown> = Object.create(null)
    let count = 0
    // Every item of every list, the holes an index leaves included: `a[9999]=1` is a list of 10,000 items to whatever
    // walks it next (a rule, a loop, a log line), so the items, like the fields, stay within `maxFields`.
    let items = 0
    for (const [name, value] of entries) {
        if (++count > options.maxFields) throw new HttpError(413, `The form has more than ${options.maxFields} fields.`)
        const keys = keysOf(name) ?? [name]
        if (keys.length - 1 > options.maxDepth) throw new HttpError(400, `The form field "${name.slice(0, 50)}" is nested too deeply.`)
        if (keys.some((key) => forbidden.includes(key)))
            throw new HttpError(400, `The form contains the forbidden key "${name.slice(0, 50)}".`)
        let current: Container = root
        keys.forEach((key, index) => {
            const last = index === keys.length - 1
            const nextKey = keys[index + 1]
            const listNext = nextKey === '' || /^\d+$/.test(nextKey ?? '')
            if (Array.isArray(current)) {
                const position = key === '' ? current.length : Number(key)
                if (!Number.isInteger(position) || position < 0 || position > 10_000)
                    throw new HttpError(400, `The form field "${name.slice(0, 50)}" has an invalid index.`)
                if (position >= current.length) {
                    items += position + 1 - current.length
                    if (items > options.maxFields) throw new HttpError(413, `The form's lists have more than ${options.maxFields} items.`)
                }
                if (last) current[position] = value
                else {
                    current[position] ??= listNext ? [] : Object.create(null)
                    current = current[position] as Container
                }
                return
            }
            const target = current as Record<string, unknown>
            if (last) {
                target[key] = value
                return
            }
            if (target[key] === undefined || typeof target[key] !== 'object') target[key] = listNext ? [] : Object.create(null)
            current = target[key] as Container
        })
    }
    return root
}
