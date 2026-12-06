import { anyone, input, v } from 'mimarjs/validation'

/** Says who may send it. */
export const Contact = input({ email: v.string().required().email() }).authorize(anyone)

/** Made per request: not an input itself, so boot leaves it alone. */
export function contactAbout(subject: string) {
    return input({
        body: v
            .string()
            .required()
            .max(subject.length * 100),
    }).authorize(anyone)
}
