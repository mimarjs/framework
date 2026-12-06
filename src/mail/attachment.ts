// Attachments and inline images. A mailable lists its files with `attachments: (data) => [attach.path(…)]`; its view
// embeds an image with `embed.path(…)` (the view's second argument), which gives the `cid:` URL for an <img src>. Files
// are read when the message is built, which for queued mail is on the worker, so a queued message carries only its data.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { MimarError } from '../errors/index.ts'
import { http } from '../http-client/index.ts'
import { mimeTypeOf, storage } from '../storage/index.ts'
import { isContentType, MailHeaderError } from './mime.ts'
import type { MailAttachment } from './transport.ts'

/** Where an attachment's bytes come from. */
export type AttachmentSource =
    | { readonly kind: 'path'; readonly path: string }
    | { readonly kind: 'storage'; readonly path: string; readonly disk: string | null }
    | { readonly kind: 'data'; readonly content: Uint8Array | string }
    | { readonly kind: 'url'; readonly url: string }

export interface AttachmentOptions {
    /** The file's name in the message. Default: the name the source gives. */
    readonly name?: string
    /** Its type, such as `application/pdf`. Default: from the name's extension. */
    readonly contentType?: string
}

/** A file to attach or embed, as `attach` and `embed` make it. Its bytes are read when the message is built. */
export interface Attachment {
    readonly source: AttachmentSource
    readonly name: string | null
    readonly contentType: string | null
}

/** Thrown when an attachment cannot be read. Nothing has been sent. */
export class AttachmentError extends MimarError {
    constructor(message: string, cause?: unknown) {
        super('E_MAIL_ATTACHMENT', message, cause === undefined ? {} : { cause })
    }
}

function make(source: AttachmentSource, options: AttachmentOptions): Attachment {
    if (options.name !== undefined && (typeof options.name !== 'string' || options.name.trim() === '')) {
        throw new AttachmentError('An attachment\'s name is the file name the message shows, such as "invoice.pdf".')
    }
    if (options.contentType !== undefined && !isContentType(options.contentType)) {
        throw new MailHeaderError(`${JSON.stringify(options.contentType)} is not a type such as application/pdf.`)
    }
    return Object.freeze({ source: Object.freeze(source), name: options.name ?? null, contentType: options.contentType ?? null })
}

/** Files for a mailable's `attachments`: `attachments: (data) => [attach.storage(`invoices/${data.id}.pdf`)]`. */
export const attach = Object.freeze({
    /** A file on this machine; a relative path is from the application's folder. */
    path: (path: string, options: AttachmentOptions = {}): Attachment => make({ kind: 'path', path }, options),
    /** A file on a storage disk (the default disk unless `disk` names one). */
    storage: (path: string, options: AttachmentOptions & { readonly disk?: string } = {}): Attachment =>
        make({ kind: 'storage', path, disk: options.disk ?? null }, options),
    /** Bytes or text you already have, under a file name. */
    data: (content: Uint8Array | string, name: string, contentType?: string): Attachment =>
        make({ kind: 'data', content }, { name, ...(contentType === undefined ? {} : { contentType }) }),
    /**
     * A file fetched with the HTTP client when the message is built. The URL is fetched as given: never build it from
     * what a visitor sent. Fetch such a URL yourself with `http.safe()` and attach the bytes with `attach.data()`.
     */
    url: (url: string, options: AttachmentOptions = {}): Attachment => make({ kind: 'url', url }, options),
})

/** Inline images, for a view: `<img src="${embed.path('resources/images/logo.png')}" alt="Logo">`. */
export interface Embed {
    /** An image on this machine; a relative path is from the application's folder. Gives its `cid:` URL. */
    path(path: string, options?: AttachmentOptions): string
    /** An image on a storage disk. Gives its `cid:` URL. */
    storage(path: string, options?: AttachmentOptions & { readonly disk?: string }): string
    /** Image bytes you already have, under a file name. Gives their `cid:` URL. */
    data(content: Uint8Array, name: string, contentType?: string): string
}

/** What a mailable's view receives after its data. */
export interface MailViewContext {
    /** Inline images: each call attaches the image to the message and gives the `cid:` URL to show it. */
    readonly embed: Embed
}

/** An image a view embedded, with the content id its `cid:` URL names. */
export interface Embedded {
    readonly attachment: Attachment
    readonly contentId: string
}

/** A fresh `embed` for one rendering, and the images it collected. */
export function embedder(): { readonly context: MailViewContext; readonly embedded: readonly Embedded[] } {
    const embedded: Embedded[] = []
    const add = (attachment: Attachment) => {
        const contentId = `${randomUUID()}@mimar`
        embedded.push({ attachment, contentId })
        return `cid:${contentId}`
    }
    const embed: Embed = Object.freeze({
        path: (path: string, options: AttachmentOptions = {}) => add(attach.path(path, options)),
        storage: (path: string, options: AttachmentOptions & { readonly disk?: string } = {}) => add(attach.storage(path, options)),
        data: (content: Uint8Array, name: string, contentType?: string) => add(attach.data(content, name, contentType)),
    })
    return { context: Object.freeze({ embed }), embedded }
}

function describe(source: AttachmentSource): string {
    switch (source.kind) {
        case 'path':
            return source.path
        case 'storage':
            return `${source.path} on the ${source.disk ?? 'default'} disk`
        case 'url':
            return source.url
        case 'data':
            return 'the data given'
    }
}

/** Reads an attachment's bytes, for a message about to be sent. */
export async function readAttachment(attachment: Attachment, basePath: string, contentId: string | null): Promise<MailAttachment> {
    const { source } = attachment
    let content: Uint8Array
    let name: string
    let type: string | null = attachment.contentType
    try {
        switch (source.kind) {
            case 'path': {
                const file = isAbsolute(source.path) ? source.path : resolve(basePath, source.path)
                content = new Uint8Array(await readFile(file))
                name = attachment.name ?? basename(file)
                break
            }
            case 'storage': {
                const disk = source.disk === null ? storage.disk() : storage.disk(source.disk)
                content = await disk.getOrFail(source.path)
                name = attachment.name ?? basename(source.path)
                break
            }
            case 'data': {
                content = typeof source.content === 'string' ? new TextEncoder().encode(source.content) : source.content
                name = attachment.name ?? 'attachment'
                break
            }
            case 'url': {
                const response = (await http.get(source.url)).throw()
                content = await response.bytes()
                name = attachment.name ?? (basename(new URL(response.url || source.url).pathname) || 'attachment')
                const sent = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? null
                if (type === null && sent !== null && sent !== '' && isContentType(sent)) type = sent
                break
            }
        }
    } catch (error) {
        throw new AttachmentError(
            `The attachment ${describe(source)} could not be read: ${error instanceof Error ? error.message : String(error)}`,
            error,
        )
    }
    return Object.freeze({ filename: name, contentType: type ?? mimeTypeOf(name), content, contentId })
}
