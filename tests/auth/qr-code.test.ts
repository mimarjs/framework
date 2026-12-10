// The QR encoder behind twoFactor.qrCode(): its Reed-Solomon codewords against the standard's worked example, its
// tables, format and version bits, and its matrices read back by a small decoder below, for every mask and versions 1
// to 40. (Its output was also checked once with macOS's Vision barcode reader, which read every version and mask.)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
    alignmentPositions,
    dataCodewords,
    errorCorrection,
    formatBits,
    masked,
    type QrMatrix,
    qrMatrix,
    rawDataModules,
    versionBits,
} from '../../src/auth/qr-code.ts'

test('error correction matches the standard\'s "HELLO WORLD" at 1-M', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]
    assert.deepEqual(errorCorrection(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
})

test('capacities, alignment positions, format and version bits match the standard', () => {
    // Data codewords at level M.
    const capacities: [number, number][] = [
        [1, 16],
        [2, 28],
        [5, 86],
        [7, 124],
        [10, 216],
        [20, 669],
        [40, 2334],
    ]
    for (const [version, codewords] of capacities) assert.equal(dataCodewords(version), codewords, `version ${version}`)
    assert.equal(Math.floor(rawDataModules(40) / 8), 3706)
    assert.deepEqual(alignmentPositions(1), [])
    assert.deepEqual(alignmentPositions(2), [6, 18])
    assert.deepEqual(alignmentPositions(7), [6, 22, 38])
    assert.deepEqual(alignmentPositions(32), [6, 34, 60, 86, 112, 138])
    assert.deepEqual(alignmentPositions(40), [6, 30, 58, 86, 114, 142, 170])
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(formatBits), [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0])
    assert.equal(versionBits(7), 0x07c94)
    assert.equal(versionBits(8), 0x085bc)
    assert.equal(versionBits(40), 0x28c69)
})

/** Which modules hold function patterns, as a decoder works them out from the version. */
function functionModules(version: number): boolean[][] {
    const size = version * 4 + 17
    const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
    const mark = (x0: number, y0: number, width: number, height: number) => {
        for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) reserved[y]![x] = true
    }
    mark(0, 0, 9, 9)
    mark(size - 8, 0, 8, 9)
    mark(0, size - 8, 9, 8)
    mark(6, 0, 1, size)
    mark(0, 6, size, 1)
    const positions = alignmentPositions(version)
    const last = positions.length - 1
    positions.forEach((x, i) => {
        positions.forEach((y, j) => {
            // Not on the three finder patterns' corners.
            if (!((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0))) mark(x - 2, y - 2, 5, 5)
        })
    })
    if (version >= 7) {
        mark(size - 11, 0, 3, 6)
        mark(0, size - 11, 6, 3)
    }
    return reserved
}

/** Reads a matrix back: format bits, mask, codewords, blocks (checking each block's error correction), the text. */
function decode(matrix: QrMatrix): string {
    const { size, version, modules } = matrix
    let format = 0
    for (let index = 0; index <= 5; index++) format |= (modules[index]![8] ? 1 : 0) << index
    format |= (modules[7]![8] ? 1 : 0) << 6
    format |= (modules[8]![8] ? 1 : 0) << 7
    format |= (modules[8]![7] ? 1 : 0) << 8
    for (let index = 9; index < 15; index++) format |= (modules[8]![14 - index] ? 1 : 0) << index
    const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((candidate) => formatBits(candidate) === format)
    assert.notEqual(mask, undefined, 'the format bits are level M with a mask')
    assert.equal(mask, matrix.mask)
    if (version >= 7) {
        let bits = 0
        for (let index = 0; index < 18; index++) bits |= (modules[Math.floor(index / 3)]![size - 11 + (index % 3)] ? 1 : 0) << index
        assert.equal(bits, versionBits(version), 'the version bits')
    }
    const reserved = functionModules(version)
    const bits: number[] = []
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5
        for (let vertical = 0; vertical < size; vertical++) {
            for (let column = 0; column < 2; column++) {
                const x = right - column
                const y = ((right + 1) & 2) === 0 ? size - 1 - vertical : vertical
                if (!reserved[y]![x]) bits.push(modules[y]![x]! !== masked(mask!, x, y) ? 1 : 0)
            }
        }
    }
    const raw = Math.floor(rawDataModules(version) / 8)
    const codewords: number[] = []
    for (let index = 0; index < raw; index++) {
        codewords.push(bits.slice(index * 8, index * 8 + 8).reduce((byte, bit) => (byte << 1) | bit, 0))
    }
    // De-interleave: short blocks first, each with one data codeword fewer.
    const data = dataCodewords(version)
    const eccTotal = raw - data
    const blockCount = blocksFor(version)
    const eccLength = eccTotal / blockCount
    const shortBlocks = blockCount - (raw % blockCount)
    const shortData = Math.floor(raw / blockCount) - eccLength
    const blocks: number[][] = Array.from({ length: blockCount }, () => [])
    let offset = 0
    for (let column = 0; column <= shortData; column++) {
        for (let block = 0; block < blockCount; block++) {
            if (column === shortData && block < shortBlocks) continue
            blocks[block]!.push(codewords[offset++]!)
        }
    }
    const eccs: number[][] = Array.from({ length: blockCount }, () => [])
    for (let column = 0; column < eccLength; column++)
        for (let block = 0; block < blockCount; block++) eccs[block]!.push(codewords[offset++]!)
    blocks.forEach((block, index) => {
        assert.deepEqual(errorCorrection(block, eccLength), eccs[index], `block ${index}'s error correction`)
    })
    const stream = blocks.flat()
    const streamBits = stream.flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((bit) => (byte >>> bit) & 1))
    const read = (start: number, length: number) => streamBits.slice(start, start + length).reduce((value, bit) => value * 2 + bit, 0)
    assert.equal(read(0, 4), 0b0100, 'byte mode')
    const countLength = version <= 9 ? 8 : 16
    const length = read(4, countLength)
    const bytes = Array.from({ length }, (_, index) => read(4 + countLength + index * 8, 8))
    return new TextDecoder().decode(new Uint8Array(bytes))
}

/** The number of error correction blocks at level M, from the standard's table. */
function blocksFor(version: number): number {
    return [
        0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40,
        43, 45, 47, 49,
    ][version]!
}

test('every mask reads back, and the chosen version is the smallest that holds the text', () => {
    const url =
        'otpauth://totp/Acme:ada%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Acme&algorithm=SHA1&digits=6&period=30'
    for (let mask = 0; mask < 8; mask++) assert.equal(decode(qrMatrix(url, mask)), url, `mask ${mask}`)
    const best = qrMatrix(url)
    assert.equal(best.version, 8)
    assert.equal(best.size, 49)
    assert.equal(decode(best), url)
})

test('versions 1 to 40 read back, UTF-8 included', () => {
    const texts = ['A', 'héllo wörld ✓']
    for (const length of [40, 100, 150, 300, 600, 1000, 1500, 2000, 2331]) {
        texts.push(Array.from({ length }, (_, index) => String.fromCharCode(33 + ((index * 7) % 90))).join(''))
    }
    const versions = new Set<number>()
    for (const text of texts) {
        const matrix = qrMatrix(text)
        versions.add(matrix.version)
        assert.equal(decode(matrix), text, `${text.length} characters`)
    }
    assert.ok(versions.has(1) && versions.has(40), [...versions].join(', '))
})

test('a text too long for any version says how much fits', () => {
    assert.throws(() => qrMatrix('x'.repeat(2332)), {
        code: 'E_QR_TOO_LONG',
        message: 'A QR code at error correction level M holds at most 2331 bytes; this text has 2332.',
    })
})
