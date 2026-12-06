import { channel, presenceChannel } from 'mimarjs/broadcast'
import { defineEvent } from 'mimarjs/events'

/** Broadcast with its whole payload under its own name, on a public channel and every room's presence channel. */
export const Announcement = defineEvent<{ text: string; rooms: number[] }>('announcements.made', {
    broadcast: {
        on: (payload) => [
            channel('announcements'),
            ...payload.rooms.map((room) => presenceChannel(`rooms.${room}`)),
            channel('announcements'),
        ],
    },
})
