// The part of busboy's API the multipart parser uses. busboy ships no type declarations.
declare module 'busboy' {
    import type { Writable, Readable } from 'node:stream'
    interface FileInfo {
        filename: string
        encoding: string
        mimeType: string
    }
    interface FieldInfo {
        nameTruncated: boolean
        valueTruncated: boolean
        encoding: string
        mimeType: string
    }
    interface Limits {
        fieldNameSize?: number
        fieldSize?: number
        fields?: number
        fileSize?: number
        files?: number
        parts?: number
        headerPairs?: number
    }
    interface Busboy extends Writable {
        on(event: 'field', listener: (name: string, value: string, info: FieldInfo) => void): this
        on(event: 'file', listener: (name: string, stream: Readable & { truncated?: boolean }, info: FileInfo) => void): this
        on(event: 'filesLimit' | 'fieldsLimit' | 'partsLimit' | 'close' | 'finish', listener: () => void): this
        on(event: 'error', listener: (error: Error) => void): this
    }
    export default function busboy(options: { headers: Record<string, string>; limits?: Limits; preservePath?: boolean }): Busboy
}
