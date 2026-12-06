import { MimarError } from '../errors/index.ts';
import type { MailAttachment } from './transport.ts';
/** Where an attachment's bytes come from. */
export type AttachmentSource = {
    readonly kind: 'path';
    readonly path: string;
} | {
    readonly kind: 'storage';
    readonly path: string;
    readonly disk: string | null;
} | {
    readonly kind: 'data';
    readonly content: Uint8Array | string;
} | {
    readonly kind: 'url';
    readonly url: string;
};
export interface AttachmentOptions {
    /** The file's name in the message. Default: the name the source gives. */
    readonly name?: string;
    /** Its type, such as `application/pdf`. Default: from the name's extension. */
    readonly contentType?: string;
}
/** A file to attach or embed, as `attach` and `embed` make it. Its bytes are read when the message is built. */
export interface Attachment {
    readonly source: AttachmentSource;
    readonly name: string | null;
    readonly contentType: string | null;
}
/** Thrown when an attachment cannot be read. Nothing has been sent. */
export declare class AttachmentError extends MimarError {
    constructor(message: string, cause?: unknown);
}
/** Files for a mailable's `attachments`: `attachments: (data) => [attach.storage(`invoices/${data.id}.pdf`)]`. */
export declare const attach: Readonly<{
    /** A file on this machine; a relative path is from the application's folder. */
    path: (path: string, options?: AttachmentOptions) => Attachment;
    /** A file on a storage disk (the default disk unless `disk` names one). */
    storage: (path: string, options?: AttachmentOptions & {
        readonly disk?: string;
    }) => Attachment;
    /** Bytes or text you already have, under a file name. */
    data: (content: Uint8Array | string, name: string, contentType?: string) => Attachment;
    /**
     * A file fetched with the HTTP client when the message is built. The URL is fetched as given: never build it from
     * what a visitor sent. Fetch such a URL yourself with `http.safe()` and attach the bytes with `attach.data()`.
     */
    url: (url: string, options?: AttachmentOptions) => Attachment;
}>;
/** Inline images, for a view: `<img src="${embed.path('resources/images/logo.png')}" alt="Logo">`. */
export interface Embed {
    /** An image on this machine; a relative path is from the application's folder. Gives its `cid:` URL. */
    path(path: string, options?: AttachmentOptions): string;
    /** An image on a storage disk. Gives its `cid:` URL. */
    storage(path: string, options?: AttachmentOptions & {
        readonly disk?: string;
    }): string;
    /** Image bytes you already have, under a file name. Gives their `cid:` URL. */
    data(content: Uint8Array, name: string, contentType?: string): string;
}
/** What a mailable's view receives after its data. */
export interface MailViewContext {
    /** Inline images: each call attaches the image to the message and gives the `cid:` URL to show it. */
    readonly embed: Embed;
}
/** An image a view embedded, with the content id its `cid:` URL names. */
export interface Embedded {
    readonly attachment: Attachment;
    readonly contentId: string;
}
/** A fresh `embed` for one rendering, and the images it collected. */
export declare function embedder(): {
    readonly context: MailViewContext;
    readonly embedded: readonly Embedded[];
};
/** Reads an attachment's bytes, for a message about to be sent. */
export declare function readAttachment(attachment: Attachment, basePath: string, contentId: string | null): Promise<MailAttachment>;
