// What a request can carry: query parameters, headers, a timeout, and one kind of body.
import { MimarError } from '../errors/index.ts'
import type { DurationInput } from '../support/index.ts'
import type { BodyValue } from './transport.ts'

/** A query or form value. `null` and `undefined` leave the key out; an array repeats it: `tag=a&tag=b`. */
export type ParameterValue = string | number | boolean | null | undefined | readonly (string | number | boolean)[]

/** A multipart field: text, or a file as a `Blob` or `File` (`File` carries the file name). */
export type MultipartValue = string | number | boolean | Blob | null | undefined | readonly (string | number | boolean | Blob)[]

/** What every request may give, whatever its method. */
export interface HttpRequestBase {
    /** Added to the URL's query string: `{ per_page: 5 }`. */
    readonly query?: Readonly<Record<string, ParameterValue>>
    /** Headers for this request; they replace the client's headers of the same name. */
    readonly headers?: Readonly<Record<string, string>>
    /** How long the request may take, response body included. Default: the client's, 30 seconds unless changed. */
    readonly timeout?: DurationInput
}

/** A JSON body: `{ json: { name: 'Ada' } }`, sent as `application/json`. */
export interface JsonBody extends HttpRequestBase {
    readonly json: unknown
    readonly form?: never
    readonly multipart?: never
    readonly body?: never
    readonly contentType?: never
}

/** A URL-encoded form body: `{ form: { name: 'Ada' } }`, sent as `application/x-www-form-urlencoded`. */
export interface FormBody extends HttpRequestBase {
    readonly form: Readonly<Record<string, ParameterValue>>
    readonly json?: never
    readonly multipart?: never
    readonly body?: never
    readonly contentType?: never
}

/** A multipart body, for files: `{ multipart: { avatar: await openAsBlob(path), name: 'Ada' } }`. */
export interface MultipartBody extends HttpRequestBase {
    readonly multipart: Readonly<Record<string, MultipartValue>>
    readonly json?: never
    readonly form?: never
    readonly body?: never
    readonly contentType?: never
}

/** A raw body, with its content type: text, bytes, a `Blob`, or a stream (a stream cannot be retried). */
export interface RawBody extends HttpRequestBase {
    readonly body: string | Uint8Array | Blob | ReadableStream<Uint8Array>
    /** The `Content-Type` header. Default: none for a stream or bytes, `text/plain;charset=UTF-8` for text. */
    readonly contentType?: string
    readonly json?: never
    readonly form?: never
    readonly multipart?: never
}

/** A request without a body. */
export interface NoBody extends HttpRequestBase {
    readonly json?: never
    readonly form?: never
    readonly multipart?: never
    readonly body?: never
    readonly contentType?: never
}

/** The options of `get` and `head`, which send no body. */
export type HttpQueryOptions = NoBody

/** The options of `post`, `put`, `patch` and `delete`: at most one of `json`, `form`, `multipart` and `body`. */
export type HttpRequestOptions = NoBody | JsonBody | FormBody | MultipartBody | RawBody

/** A body ready for a transport, and the content type it implies. */
export interface EncodedBody {
    readonly value: BodyValue | null
    readonly contentType: string | null
}

const noBody: EncodedBody = Object.freeze({ value: null, contentType: null })

function parameterText(value: string | number | boolean): string {
    return typeof value === 'string' ? value : String(value)
}

/** Appends parameters to a query string or a form, in the given order. */
export function appendParameters(target: URLSearchParams, values: Readonly<Record<string, ParameterValue>>): void {
    for (const [key, value] of Object.entries(values)) {
        if (value === null || value === undefined) continue
        if (Array.isArray(value))
            for (const item of value as readonly (string | number | boolean)[]) target.append(key, parameterText(item))
        else target.append(key, parameterText(value as string | number | boolean))
    }
}

/** Encodes the one body an options object gives. Mistakes are thrown here, at the call. */
export function encodeBody(method: string, options: HttpRequestOptions): EncodedBody {
    const kinds = (['json', 'form', 'multipart', 'body'] as const).filter((kind) => options[kind] !== undefined)
    if (kinds.length > 1) {
        throw new MimarError(
            'E_HTTP_CLIENT_BODY',
            `A request has one body, but this ${method} request gives ${kinds.join(' and ')}. Keep one of them.`,
        )
    }
    if ('json' in options && options.json !== undefined) {
        const text = JSON.stringify(options.json)
        if (text === undefined) {
            throw new MimarError(
                'E_HTTP_CLIENT_BODY',
                `The json body of this ${method} request cannot be written as JSON. Give an object, an array or a value.`,
            )
        }
        return { value: text, contentType: 'application/json' }
    }
    if ('form' in options && options.form !== undefined) {
        const form = new URLSearchParams()
        appendParameters(form, options.form)
        return { value: form, contentType: 'application/x-www-form-urlencoded;charset=UTF-8' }
    }
    if ('multipart' in options && options.multipart !== undefined) {
        const data = new FormData()
        for (const [key, value] of Object.entries(options.multipart)) {
            if (value === null || value === undefined) continue
            for (const item of Array.isArray(value)
                ? (value as readonly (string | number | boolean | Blob)[])
                : [value as string | number | boolean | Blob]) {
                if (item instanceof Blob) data.append(key, item)
                else data.append(key, parameterText(item))
            }
        }
        // FormData chooses the boundary, so fetch writes the content type.
        return { value: data, contentType: null }
    }
    if ('body' in options && options.body !== undefined) {
        const body = options.body
        if (typeof body === 'string') return { value: body, contentType: options.contentType ?? 'text/plain;charset=UTF-8' }
        if (body instanceof Blob) return { value: body, contentType: options.contentType ?? (body.type === '' ? null : body.type) }
        return { value: body, contentType: options.contentType ?? null }
    }
    return noBody
}
