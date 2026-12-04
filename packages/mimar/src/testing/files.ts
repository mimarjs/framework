// Files for upload tests: `app.post(url, { multipart: { avatar: fakeFile.image('avatar.png', 640, 480) } })`.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { crc32 } from 'node:zlib'

function chunk(type: string, data: Uint8Array): Buffer {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const checksum = Buffer.alloc(4)
    checksum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, checksum])
}

/** A valid PNG header of the given size, enough for type detection and dimension checks. */
function png(width: number, height: number): Buffer {
    const header = Buffer.alloc(13)
    header.writeUInt32BE(width, 0)
    header.writeUInt32BE(height, 4)
    header[8] = 8 // bit depth
    header[9] = 2 // colour type: truecolour
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IEND', new Uint8Array()),
    ])
}

export const fakeFile = Object.freeze({
    /** A file of `size` bytes (zeros), with the type the client will claim. */
    create(name: string, size: number, claimedType = 'application/octet-stream'): File {
        return new File([new Uint8Array(size)], name, { type: claimedType })
    },
    /** A PNG image of the given dimensions. */
    image(name: string, width: number, height: number, claimedType = 'image/png'): File {
        return new File([new Uint8Array(png(width, height))], name, { type: claimedType })
    },
    /** A text file. */
    text(name: string, content: string, claimedType = 'text/plain'): File {
        return new File([content], name, { type: claimedType })
    },
    /** A file read from disk. */
    fromPath(path: string, claimedType = 'application/octet-stream'): File {
        return new File([new Uint8Array(readFileSync(path))], basename(path), { type: claimedType })
    },
})
