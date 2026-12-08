import type { Readable } from 'node:stream';
/** The type of a file from its first bytes: `{ type, extension }`, or plain text, or binary data. */
export declare function sniff(bytes: Uint8Array): {
    type: string;
    extension: string;
};
/**
 * A client's file name as it may be shown: without control characters (C0, DEL, C1), the line and paragraph
 * separators (U+2028, U+2029, which end a line in logs and in script), and the characters that reorder text
 * (bidirectional marks, embeddings, overrides and isolates, which can show `report\u202Efdp.exe` as `reportexe.pdf`),
 * and at most 255 characters.
 */
export declare function clientFileName(name: string): string;
/** Width and height of a PNG, GIF, JPEG or WebP image, read from its header. */
export declare function imageSize(bytes: Uint8Array): {
    width: number;
    height: number;
} | null;
/** Options of `file.store()` and `file.storeAs()`. */
export interface StoreUploadedFileOptions {
    /** The disk: `public`, `s3`… Default: the default disk (FILESYSTEM_DISK). */
    readonly disk?: string;
}
/** Puts uploaded files on a disk, for `file.store()`. The storage module provides it. */
export declare abstract class UploadedFileStore {
    /** Stores `file` as `name` in `directory` on `disk` (null for the default one); gives the path. */
    abstract store(file: UploadedFile, directory: string, name: string, disk: string | null): Promise<string>;
}
/** A file from a multipart request, already on disk in a temporary folder that is removed after the response. */
export declare class UploadedFile {
    #private;
    /**
     * The client's name for the file, without control or bidirectional characters and at most 255 characters long.
     * Untrusted: shown to people, never used for a path.
     */
    readonly name: string;
    readonly size: number;
    /** The type detected from the file's bytes. */
    readonly mimeType: string;
    /** The extension for the detected type. */
    readonly extension: string;
    /** The type the client claimed. Untrusted. */
    readonly clientMimeType: string;
    /** Where the temporary copy is. It is removed after the response. */
    readonly path: string;
    constructor(init: {
        name: string;
        size: number;
        clientMimeType: string;
        path: string;
        head: Uint8Array;
    });
    /**
     * Whether the detected type is an image that cannot run script: JPEG, PNG, GIF, WebP, AVIF, HEIC or HEIF, BMP, ICO.
     * An SVG is a document that runs script when opened on its own: it counts only with `{ svg: true }`.
     */
    isImage(options?: {
        svg?: boolean;
    }): boolean;
    /** Width and height, for images whose header can be read. */
    dimensions(): {
        width: number;
        height: number;
    } | null;
    stream(): Readable;
    bytes(): Promise<Uint8Array>;
    /**
     * Stores the file on a disk under a new random name, with the extension of its detected type, and gives its path:
     * `await avatar.store('avatars', { disk: 'public' })`.
     */
    store(directory: string, options?: StoreUploadedFileOptions): Promise<string>;
    /** Stores the file on a disk as `name` in `directory`, and gives its path. Choose the name yourself, never from `name`. */
    storeAs(directory: string, name: string, options?: StoreUploadedFileOptions): Promise<string>;
    toJSON(): Record<string, unknown>;
    /** Reads the first bytes of a file on disk (for files that did not come through a request, such as `fakeFile`). */
    static headOf(path: string): Promise<Uint8Array>;
}
