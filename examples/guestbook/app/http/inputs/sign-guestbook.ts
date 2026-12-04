import { anyone, input, v } from 'mimar/validation'

/** What the guestbook form sends. Anyone may sign. */
export const SignGuestbook = input({
    name: v.string().required().max(80),
    message: v.string().required().min(3).max(1000),
    photo: v.file().image().maxSize('2mb'),
}).authorize(anyone)
