// Uploaded files. The type is detected from the file's leading bytes, never taken from the client's header, and the
// client's file name is kept only as information: it is never used for a path.
import { createReadStream } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { scope } from '../scope/index.ts'

interface Signature {
    readonly type: string
    readonly extension: string
    readonly test: (bytes: Uint8Array) => boolean
}

const ascii = (bytes: Uint8Array, offset: number, text: string) =>
    [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0))
const starts = (bytes: Uint8Array, ...values: number[]) => values.every((value, index) => bytes[index] === value)

/** The file types recognised from their first bytes, most specific first. */
const signatures: readonly Signature[] = Object.freeze([
    { type: 'image/jpeg', extension: 'jpg', test: (b) => starts(b, 0xff, 0xd8, 0xff) },
    { type: 'image/png', extension: 'png', test: (b) => starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
    { type: 'image/gif', extension: 'gif', test: (b) => ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a') },
    { type: 'image/webp', extension: 'webp', test: (b) => ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP') },
    { type: 'image/bmp', extension: 'bmp', test: (b) => ascii(b, 0, 'BM') },
    { type: 'image/x-icon', extension: 'ico', test: (b) => starts(b, 0x00, 0x00, 0x01, 0x00) },
    { type: 'application/pdf', extension: 'pdf', test: (b) => ascii(b, 0, '%PDF-') },
    { type: 'application/zip', extension: 'zip', test: (b) => starts(b, 0x50, 0x4b, 0x03, 0x04) },
    { type: 'application/gzip', extension: 'gz', test: (b) => starts(b, 0x1f, 0x8b) },
    { type: 'audio/mpeg', extension: 'mp3', test: (b) => ascii(b, 0, 'ID3') || starts(b, 0xff, 0xfb) },
    { type: 'audio/wav', extension: 'wav', test: (b) => ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE') },
    { type: 'audio/ogg', extension: 'ogg', test: (b) => ascii(b, 0, 'OggS') },
    { type: 'video/webm', extension: 'webm', test: (b) => starts(b, 0x1a, 0x45, 0xdf, 0xa3) },
])

/** The brands of MP4 video: ISO base media, MP4 versions 1 and 2, H.264, MPEG-DASH, and Apple's M4V. */
const mp4Brands: readonly string[] = ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'M4V ']
/** HEIC images and image sequences. */
const heicBrand = /^he[iv][cxms]$/

/**
 * An ISO media file (MP4, QuickTime, M4A, 3GP, HEIC, HEIF, AVIF) by the brands of its leading `ftyp` box: its major
 * brand, and for the generic HEIF brands the compatible ones that say what the image is. A brand not listed is not
 * reported as any of these.
 */
function isoMedia(bytes: Uint8Array): { type: string; extension: string } | null {
    if (bytes.length < 12 || !ascii(bytes, 4, 'ftyp')) return null
    const brand = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
    const major = brand(8)
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0)
    const end = size >= 16 ? Math.min(bytes.length, size) : 16
    const compatible: string[] = []
    for (let offset = 16; offset + 4 <= end; offset += 4) compatible.push(brand(offset))
    const avif = { type: 'image/avif', extension: 'avif' }
    const heic = { type: 'image/heic', extension: 'heic' }
    if (major === 'avif' || major === 'avis') return avif
    if (heicBrand.test(major)) return heic
    if (major === 'mif1' || major === 'msf1') {
        if (compatible.includes('avif') || compatible.includes('avis')) return avif
        if (compatible.some((name) => heicBrand.test(name))) return heic
        return { type: 'image/heif', extension: 'heif' }
    }
    if (major === 'qt  ') return { type: 'video/quicktime', extension: 'mov' }
    if (major === 'M4A ' || major === 'M4B ') return { type: 'audio/mp4', extension: 'm4a' }
    if (major.startsWith('3gp')) return { type: 'video/3gpp', extension: '3gp' }
    if (major.startsWith('3g2')) return { type: 'video/3gpp2', extension: '3g2' }
    if (mp4Brands.includes(major)) return { type: 'video/mp4', extension: 'mp4' }
    return null
}

/** The type of a file from its first bytes: `{ type, extension }`, or plain text, or binary data. */
export function sniff(bytes: Uint8Array): { type: string; extension: string } {
    const media = isoMedia(bytes)
    if (media !== null) return media
    for (const signature of signatures) if (signature.test(bytes)) return { type: signature.type, extension: signature.extension }
    const head = Buffer.from(bytes.subarray(0, 512)).toString('utf8')
    if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(head)) return { type: 'image/svg+xml', extension: 'svg' }
    if (bytes.length > 0 && !bytes.subarray(0, 512).includes(0)) return { type: 'text/plain', extension: 'txt' }
    return { type: 'application/octet-stream', extension: 'bin' }
}

/**
 * A client's file name as it may be shown: without control characters (C0, DEL, C1), the line and paragraph
 * separators (U+2028, U+2029, which end a line in logs and in script), and the characters that reorder text
 * (bidirectional marks, embeddings, overrides and isolates, which can show `report\u202Efdp.exe` as `reportexe.pdf`),
 * and at most 255 characters.
 */
export function clientFileName(name: string): string {
    return [...name.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '')].slice(0, 255).join('')
}

/** Width and height of a PNG, GIF, JPEG or WebP image, read from its header. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    try {
        if (starts(bytes, 0x89, 0x50, 0x4e, 0x47)) return { width: view.getUint32(16), height: view.getUint32(20) }
        if (ascii(bytes, 0, 'GIF8')) return { width: view.getUint16(6, true), height: view.getUint16(8, true) }
        if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) {
            if (ascii(bytes, 12, 'VP8X'))
                return { width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(27, true) & 0xffffff) }
            if (ascii(bytes, 12, 'VP8L')) {
                const bits = view.getUint32(21, true)
                return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }
            }
            if (ascii(bytes, 12, 'VP8 ')) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
        }
        if (starts(bytes, 0xff, 0xd8)) {
            let offset = 2
            while (offset + 9 < bytes.length) {
                if (bytes[offset] !== 0xff) return null
                const marker = bytes[offset + 1]!
                const length = view.getUint16(offset + 2)
                // start-of-frame markers carry the dimensions
                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) }
                }
                offset += 2 + length
            }
        }
    } catch {
        return null
    }
    return null
}

/** Options of `file.store()` and `file.storeAs()`. */
export interface StoreUploadedFileOptions {
    /** The disk: `public`, `s3`… Default: the default disk (FILESYSTEM_DISK). */
    readonly disk?: string
}

/** Puts uploaded files on a disk, for `file.store()`. The storage module provides it. */
export abstract class UploadedFileStore {
    /** Stores `file` as `name` in `directory` on `disk` (null for the default one); gives the path. */
    abstract store(file: UploadedFile, directory: string, name: string, disk: string | null): Promise<string>
}

/** A file from a multipart request, already on disk in a temporary folder that is removed after the response. */
export class UploadedFile {
    /**
     * The client's name for the file, without control or bidirectional characters and at most 255 characters long.
     * Untrusted: shown to people, never used for a path.
     */
    readonly name: string
    readonly size: number
    /** The type detected from the file's bytes. */
    readonly mimeType: string
    /** The extension for the detected type. */
    readonly extension: string
    /** The type the client claimed. Untrusted. */
    readonly clientMimeType: string
    /** Where the temporary copy is. It is removed after the response. */
    readonly path: string
    readonly #head: Uint8Array

    constructor(init: { name: string; size: number; clientMimeType: string; path: string; head: Uint8Array }) {
        const detected = sniff(init.head)
        this.name = clientFileName(init.name)
        this.size = init.size
        this.clientMimeType = init.clientMimeType
        this.path = init.path
        this.mimeType = detected.type
        this.extension = detected.extension
        this.#head = init.head
    }

    /**
     * Whether the detected type is an image that cannot run script: JPEG, PNG, GIF, WebP, AVIF, HEIC or HEIF, BMP, ICO.
     * An SVG is a document that runs script when opened on its own: it counts only with `{ svg: true }`.
     */
    isImage(options: { svg?: boolean } = {}): boolean {
        return this.mimeType.startsWith('image/') && (this.mimeType !== 'image/svg+xml' || options.svg === true)
    }

    /** Width and height, for images whose header can be read. */
    dimensions(): { width: number; height: number } | null {
        return imageSize(this.#head)
    }

    stream(): Readable {
        return createReadStream(this.path)
    }

    bytes(): Promise<Uint8Array> {
        return readFile(this.path)
    }

    /**
     * Stores the file on a disk under a new random name, with the extension of its detected type, and gives its path:
     * `await avatar.store('avatars', { disk: 'public' })`.
     */
    store(directory: string, options: StoreUploadedFileOptions = {}): Promise<string> {
        return this.storeAs(directory, `${crypto.randomUUID()}.${this.extension}`, options)
    }

    /** Stores the file on a disk as `name` in `directory`, and gives its path. Choose the name yourself, never from `name`. */
    storeAs(directory: string, name: string, options: StoreUploadedFileOptions = {}): Promise<string> {
        return scope('file.store()')
            .app.resolve(UploadedFileStore)
            .store(this, directory, name, options.disk ?? null)
    }

    toJSON(): Record<string, unknown> {
        return { name: this.name, size: this.size, mimeType: this.mimeType }
    }

    /** Reads the first bytes of a file on disk (for files that did not come through a request, such as `fakeFile`). */
    static async headOf(path: string): Promise<Uint8Array> {
        const handle = await open(path, 'r')
        try {
            const buffer = Buffer.alloc(4096)
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
            return buffer.subarray(0, bytesRead)
        } finally {
            await handle.close()
        }
    }
}
