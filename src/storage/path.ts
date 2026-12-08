// Path containment: every path a disk is given passes through here before any driver sees it. A path is relative to
// the disk's root, written with forward slashes, and never leaves the root: `..`, absolute paths, drive letters,
// backslashes, NUL and other control characters are refused rather than repaired. So are the names Windows does not
// store as written (device names such as `aux.txt`, names ending in a dot or a space), on every system, so that an
// application behaves the same on every host.
import { MimarError } from '../errors/index.ts'

/** A path a disk refuses: it could leave the disk's root, or no disk can store it. */
export class UnsafePathError extends MimarError {
    constructor(path: string, reason: string) {
        super('E_STORAGE_PATH', `The path ${JSON.stringify(path)} cannot be used on a disk: ${reason}.`)
    }
}

/** The longest path, in UTF-8 bytes: S3's limit for a key. */
const maxBytes = 1024

/**
 * A name Windows opens as a device, whatever its extension and case: `con`, `AUX.txt`, `com1.log`, `LPT¹`, `CONIN$`,
 * and `nul:` or `nul::$DATA`. Windows compares the part before the first dot or colon, without the spaces that end it.
 */
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]) *(?:[.:]|$)/i

function check(path: unknown, kind: 'file' | 'directory'): string {
    if (typeof path !== 'string') throw new UnsafePathError(String(path), `a ${kind} path is text, not ${typeof path}`)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
    if (/[\u0000-\u001f\u007f]/.test(path)) throw new UnsafePathError(path, 'it contains a control character such as NUL or a line break')
    if (path.includes('\\')) throw new UnsafePathError(path, 'it contains a backslash; separate folders with /')
    if (path.startsWith('/')) throw new UnsafePathError(path, 'it starts with /, but paths are relative to the disk; leave the / out')
    if (new TextEncoder().encode(path).byteLength > maxBytes) throw new UnsafePathError(path, `it is longer than ${maxBytes} bytes`)
    const segments = path.split('/')
    if (segments.includes('..')) throw new UnsafePathError(path, 'it contains a .. segment')
    for (const segment of segments) {
        if (segment === '' || segment === '.') continue
        if (segment.endsWith('.') || segment.endsWith(' ')) {
            throw new UnsafePathError(
                path,
                `the name ${JSON.stringify(segment)} ends with a dot or a space, which Windows drops, and is refused on every system`,
            )
        }
        if (deviceName.test(segment)) {
            throw new UnsafePathError(
                path,
                `the name ${JSON.stringify(segment)} is reserved for a device on Windows (CON, PRN, AUX, NUL, CONIN$, CONOUT$, COM0 to COM9, LPT0 to LPT9), and refused on every system`,
            )
        }
    }
    const normalized = segments.filter((segment) => segment !== '' && segment !== '.').join('/')
    // Checked once `.` segments are gone, so that `./c:` is refused as `c:` is.
    if (/^[a-z]:/i.test(normalized)) throw new UnsafePathError(path, 'it starts with a drive letter')
    return normalized
}

/** A file's path on a disk: `reports/2026.csv`. `.` segments and repeated slashes are dropped. */
export function filePath(path: string): string {
    const normalized = check(path, 'file')
    if (normalized === '') throw new UnsafePathError(path, 'it names no file')
    if (path.endsWith('/')) throw new UnsafePathError(path, 'it ends with /, which names a folder, not a file')
    return normalized
}

/** A folder's path on a disk: `reports`, or `''` for the disk's root. */
export function directoryPath(path: string): string {
    return check(path, 'directory')
}

/** The path joined with a file name, both checked: `joinPath('avatars', 'a.png')`. */
export function joinPath(directory: string, name: string): string {
    const folder = directoryPath(directory)
    if (name.includes('/')) throw new UnsafePathError(name, 'a file name cannot contain /')
    return filePath(folder === '' ? name : `${folder}/${name}`)
}
