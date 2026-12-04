import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { UploadedFile } from 'mimar/http'
import { random } from 'mimar/str'

export interface Entry {
    readonly id: number
    readonly name: string
    readonly message: string
    /** The photo's file name in the photo folder, or null. */
    readonly photo: string | null
    readonly signedAt: Temporal.Instant
}

/**
 * The guestbook: entries kept in memory for the life of the application, photos kept on disk. A real application
 * would use the database.
 */
export class Guestbook {
    private readonly photos: string
    private readonly entries: Entry[] = []

    constructor(photos: string) {
        this.photos = photos
    }

    /** Newest first. */
    all(): Entry[] {
        return this.entries.toReversed()
    }

    find(id: number): Entry | undefined {
        return this.entries.find((entry) => entry.id === id)
    }

    async sign(entry: { name: string; message: string; photo: UploadedFile | null }, at: Temporal.Instant): Promise<Entry> {
        let photo: string | null = null
        if (entry.photo !== null) {
            // The extension comes from the detected type, never from the name the browser sent.
            photo = `${random(16)}.${entry.photo.extension}`
            await mkdir(this.photos, { recursive: true })
            await copyFile(entry.photo.path, join(this.photos, photo))
        }
        const signed: Entry = { id: this.entries.length + 1, name: entry.name, message: entry.message, photo, signedAt: at }
        this.entries.push(signed)
        return signed
    }

    /** Where an entry's photo is on disk. */
    photoPath(entry: Entry): string | null {
        return entry.photo === null ? null : join(this.photos, entry.photo)
    }
}
