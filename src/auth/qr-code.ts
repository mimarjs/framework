// QR codes, for the setup URL of an authenticator app: byte mode, error correction level M, versions 1 to 40, the mask
// chosen by the penalty rules. Written from ISO/IEC 18004; the version tables and the Reed-Solomon, alignment and
// format-bit steps follow Project Nayuki's QR Code generator (MIT), https://www.nayuki.io/page/qr-code-generator-library.
import { MimarError } from '../errors/index.ts'

/** Error correction codewords per block at level M, by version (index 0 unused). */
const eccPerBlock = [
    -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
    28, 28, 28, 28, 28, 28, 28,
]

/** Error correction blocks at level M, by version (index 0 unused). */
const eccBlocks = [
    -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40,
    43, 45, 47, 49,
]

/** Level M's two format bits. */
const levelM = 0

/** A QR code's modules: `true` is dark. Rows top to bottom, each row left to right. */
export interface QrMatrix {
    readonly size: number
    readonly version: number
    readonly mask: number
    readonly modules: readonly (readonly boolean[])[]
}

/** The bits after the 4-bit mode indicator that hold a byte segment's length. */
function countBits(version: number): number {
    return version <= 9 ? 8 : 16
}

/** Modules left for data and error correction once the function patterns are drawn. */
export function rawDataModules(version: number): number {
    let result = (16 * version + 128) * version + 64
    if (version >= 2) {
        const alignments = Math.floor(version / 7) + 2
        result -= (25 * alignments - 10) * alignments - 55
        if (version >= 7) result -= 36
    }
    return result
}

/** Data codewords (bytes) a version holds at level M. */
export function dataCodewords(version: number): number {
    return Math.floor(rawDataModules(version) / 8) - eccPerBlock[version]! * eccBlocks[version]!
}

/** The centres of the alignment patterns along one axis. */
export function alignmentPositions(version: number): number[] {
    if (version === 1) return []
    const count = Math.floor(version / 7) + 2
    const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2
    const size = version * 4 + 17
    const result = [6]
    for (let position = size - 7; result.length < count; position -= step) result.splice(1, 0, position)
    return result
}

/** Multiplies in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1. */
function multiply(x: number, y: number): number {
    let z = 0
    for (let bit = 7; bit >= 0; bit--) {
        z = (z << 1) ^ ((z >>> 7) * 0x11d)
        z ^= ((y >>> bit) & 1) * x
    }
    return z
}

/** The Reed-Solomon generator polynomial of `degree`, without its leading 1. */
function divisor(degree: number): number[] {
    const result = new Array<number>(degree - 1).fill(0)
    result.push(1)
    let root = 1
    for (let index = 0; index < degree; index++) {
        for (let term = 0; term < result.length; term++) {
            result[term] = multiply(result[term]!, root)
            if (term + 1 < result.length) result[term]! ^= result[term + 1]!
        }
        root = multiply(root, 0x02)
    }
    return result
}

/** The error correction codewords of `data` for the generator `generator`. */
export function reedSolomon(data: readonly number[], generator: readonly number[]): number[] {
    const result = generator.map(() => 0)
    for (const byte of data) {
        const factor = byte ^ result.shift()!
        result.push(0)
        generator.forEach((coefficient, index) => {
            result[index]! ^= multiply(coefficient, factor)
        })
    }
    return result
}

/** The error correction codewords of one block, `count` of them. */
export function errorCorrection(data: readonly number[], count: number): number[] {
    return reedSolomon(data, divisor(count))
}

/** The data codewords for `bytes` in the smallest version that holds them. */
function encode(bytes: Uint8Array): { version: number; codewords: number[] } {
    let version = 1
    for (; version <= 40; version++) {
        if (4 + countBits(version) + bytes.length * 8 <= dataCodewords(version) * 8) break
    }
    if (version > 40) {
        throw new MimarError(
            'E_QR_TOO_LONG',
            `A QR code at error correction level M holds at most 2331 bytes; this text has ${bytes.length}.`,
        )
    }
    const bits: number[] = []
    const append = (value: number, length: number) => {
        for (let bit = length - 1; bit >= 0; bit--) bits.push((value >>> bit) & 1)
    }
    append(0b0100, 4)
    append(bytes.length, countBits(version))
    for (const byte of bytes) append(byte, 8)
    const capacity = dataCodewords(version) * 8
    append(0, Math.min(4, capacity - bits.length))
    append(0, (8 - (bits.length % 8)) % 8)
    const codewords: number[] = []
    for (let index = 0; index < bits.length; index += 8) {
        codewords.push(bits.slice(index, index + 8).reduce((byte, bit) => (byte << 1) | bit, 0))
    }
    for (let pad = 0xec; codewords.length < capacity / 8; pad ^= 0xec ^ 0x11) codewords.push(pad)
    return { version, codewords }
}

/** Splits the data into blocks, adds each block's error correction, and interleaves them. */
export function interleave(version: number, data: readonly number[]): number[] {
    const blockCount = eccBlocks[version]!
    const eccLength = eccPerBlock[version]!
    const raw = Math.floor(rawDataModules(version) / 8)
    const shortBlocks = blockCount - (raw % blockCount)
    const shortLength = Math.floor(raw / blockCount)
    const generator = divisor(eccLength)
    const blocks: number[][] = []
    for (let index = 0, offset = 0; index < blockCount; index++) {
        const block = data.slice(offset, offset + shortLength - eccLength + (index < shortBlocks ? 0 : 1))
        offset += block.length
        const ecc = reedSolomon(block, generator)
        // A placeholder that keeps the columns aligned; it is skipped below.
        if (index < shortBlocks) block.push(0)
        blocks.push([...block, ...ecc])
    }
    const result: number[] = []
    for (let column = 0; column < blocks[0]!.length; column++) {
        blocks.forEach((block, row) => {
            if (column !== shortLength - eccLength || row >= shortBlocks) result.push(block[column]!)
        })
    }
    return result
}

/** The 15 format bits for level M and `mask`, with their BCH code and XOR mask. */
export function formatBits(mask: number): number {
    const data = (levelM << 3) | mask
    let remainder = data
    for (let index = 0; index < 10; index++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
    return ((data << 10) | remainder) ^ 0x5412
}

/** The 18 version bits (versions 7 and up), with their BCH code. */
export function versionBits(version: number): number {
    let remainder = version
    for (let index = 0; index < 12; index++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
    return (version << 12) | remainder
}

/** Whether mask `mask` flips the module at column `x`, row `y`. */
export function masked(mask: number, x: number, y: number): boolean {
    switch (mask) {
        case 0:
            return (x + y) % 2 === 0
        case 1:
            return y % 2 === 0
        case 2:
            return x % 3 === 0
        case 3:
            return (x + y) % 3 === 0
        case 4:
            return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
        case 5:
            return ((x * y) % 2) + ((x * y) % 3) === 0
        case 6:
            return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
        default:
            return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
    }
}

/** A grid of modules being drawn: what is dark, and which modules belong to function patterns. */
class Grid {
    readonly version: number
    readonly size: number
    readonly dark: boolean[][]
    readonly reserved: boolean[][]

    constructor(version: number) {
        this.version = version
        this.size = version * 4 + 17
        this.dark = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false))
        this.reserved = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false))
    }

    set(x: number, y: number, dark: boolean): void {
        this.dark[y]![x] = dark
        this.reserved[y]![x] = true
    }

    drawFunctionPatterns(): void {
        const { size } = this
        for (let index = 0; index < size; index++) {
            this.set(6, index, index % 2 === 0)
            this.set(index, 6, index % 2 === 0)
        }
        for (const [cx, cy] of [
            [3, 3],
            [size - 4, 3],
            [3, size - 4],
        ] as const) {
            for (let dy = -4; dy <= 4; dy++) {
                for (let dx = -4; dx <= 4; dx++) {
                    const distance = Math.max(Math.abs(dx), Math.abs(dy))
                    const x = cx + dx
                    const y = cy + dy
                    if (x >= 0 && x < size && y >= 0 && y < size) this.set(x, y, distance !== 2 && distance !== 4)
                }
            }
        }
        const positions = alignmentPositions(this.version)
        const last = positions.length - 1
        positions.forEach((cx, i) => {
            positions.forEach((cy, j) => {
                // The three corners are the finder patterns.
                if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return
                for (let dy = -2; dy <= 2; dy++) {
                    for (let dx = -2; dx <= 2; dx++) this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
                }
            })
        })
        // Reserved now, written once the mask is chosen.
        this.drawFormat(0)
        if (this.version >= 7) {
            const bits = versionBits(this.version)
            for (let index = 0; index < 18; index++) {
                const dark = ((bits >>> index) & 1) === 1
                const a = size - 11 + (index % 3)
                const b = Math.floor(index / 3)
                this.set(a, b, dark)
                this.set(b, a, dark)
            }
        }
    }

    drawFormat(mask: number): void {
        const { size } = this
        const bits = formatBits(mask)
        const bit = (index: number) => ((bits >>> index) & 1) === 1
        for (let index = 0; index <= 5; index++) this.set(8, index, bit(index))
        this.set(8, 7, bit(6))
        this.set(8, 8, bit(7))
        this.set(7, 8, bit(8))
        for (let index = 9; index < 15; index++) this.set(14 - index, 8, bit(index))
        for (let index = 0; index < 8; index++) this.set(size - 1 - index, 8, bit(index))
        for (let index = 8; index < 15; index++) this.set(8, size - 15 + index, bit(index))
        // The dark module, always dark.
        this.set(8, size - 8, true)
    }

    drawCodewords(codewords: readonly number[]): void {
        const { size } = this
        let index = 0
        for (let right = size - 1; right >= 1; right -= 2) {
            // The vertical timing pattern takes column 6.
            if (right === 6) right = 5
            for (let vertical = 0; vertical < size; vertical++) {
                for (let column = 0; column < 2; column++) {
                    const x = right - column
                    const upward = ((right + 1) & 2) === 0
                    const y = upward ? size - 1 - vertical : vertical
                    if (!this.reserved[y]![x] && index < codewords.length * 8) {
                        this.dark[y]![x] = ((codewords[index >>> 3]! >>> (7 - (index & 7))) & 1) === 1
                        index++
                    }
                }
            }
        }
    }

    applyMask(mask: number): void {
        for (let y = 0; y < this.size; y++) {
            for (let x = 0; x < this.size; x++) {
                if (!this.reserved[y]![x] && masked(mask, x, y)) this.dark[y]![x] = !this.dark[y]![x]
            }
        }
    }

    /** The standard's penalty score: long runs, 2×2 blocks, finder-like patterns, and an unbalanced dark ratio. */
    penalty(): number {
        const { size, dark } = this
        let score = 0
        const lines: boolean[][] = []
        for (let y = 0; y < size; y++) lines.push(dark[y]!)
        for (let x = 0; x < size; x++) lines.push(dark.map((row) => row[x]!))
        const finderLike = [
            [true, false, true, true, true, false, true, false, false, false, false],
            [false, false, false, false, true, false, true, true, true, false, true],
        ]
        for (const line of lines) {
            let run = 1
            for (let index = 1; index <= size; index++) {
                if (index < size && line[index] === line[index - 1]) {
                    run++
                    continue
                }
                if (run >= 5) score += 3 + (run - 5)
                run = 1
            }
            for (let start = 0; start + 11 <= size; start++) {
                for (const pattern of finderLike) {
                    if (pattern.every((value, offset) => line[start + offset] === value)) score += 40
                }
            }
        }
        for (let y = 0; y + 1 < size; y++) {
            for (let x = 0; x + 1 < size; x++) {
                const colour = dark[y]![x]
                if (dark[y]![x + 1] === colour && dark[y + 1]![x] === colour && dark[y + 1]![x + 1] === colour) score += 3
            }
        }
        const darkCount = dark.reduce((sum, row) => sum + row.filter(Boolean).length, 0)
        const total = size * size
        score += (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10
        return score
    }
}

/** The modules of a QR code that holds `text` as UTF-8, with the mask of lowest penalty, or `onlyMask`. */
export function qrMatrix(text: string, onlyMask?: number): QrMatrix {
    const { version, codewords } = encode(new TextEncoder().encode(text))
    const all = interleave(version, codewords)
    let best: { mask: number; score: number; grid: Grid } | null = null
    for (let mask = 0; mask < 8; mask++) {
        if (onlyMask !== undefined && mask !== onlyMask) continue
        const grid = new Grid(version)
        grid.drawFunctionPatterns()
        grid.drawCodewords(all)
        grid.applyMask(mask)
        grid.drawFormat(mask)
        const score = grid.penalty()
        if (best === null || score < best.score) best = { mask, score, grid }
    }
    const { grid, mask } = best!
    return { size: grid.size, version, mask, modules: grid.dark }
}

/**
 * An SVG of a QR code that holds `text`: dark modules on white with the standard's four-module quiet zone, scaled by
 * the element it is put in.
 */
export function qrCodeSvg(text: string): string {
    const { size, modules } = qrMatrix(text)
    const border = 4
    const width = size + border * 2
    const parts: string[] = []
    modules.forEach((row, y) => {
        row.forEach((dark, x) => {
            if (dark) parts.push(`M${x + border},${y + border}h1v1h-1z`)
        })
    })
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${width}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${width}" height="${width}" fill="#ffffff"/><path d="${parts.join('')}" fill="#000000"/></svg>`
}
