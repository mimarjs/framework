// Channel authorization: which signed-in users may subscribe to which private and presence channels. Written in
// routes/channels.ts as patterns with callbacks; the auth endpoint finds the pattern a channel's name matches and asks
// its callback.
import type { AuthUser } from '../auth/index.ts'
import { MimarError } from '../errors/index.ts'
import type { PathParams } from '../routing/index.ts'
import type { JsonObject } from '../support/index.ts'

/** What a presence channel's callback lets in with: the member's details, which every subscriber sees. */
export type PresenceMember = JsonObject

/** The callbacks `routes/channels.ts` registers: `export default (channel: Channels) => { channel.private(…) }`. */
export interface Channels {
    /**
     * Who may subscribe to the private channels a pattern matches: `channel.private('orders.{order}', async (user, {
     * order }) => (await Order.find(order))?.userId === user.id)`. A parameter matches up to the next dot.
     */
    private<const Pattern extends string>(
        pattern: Pattern,
        authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => boolean | Promise<boolean>,
    ): Channels
    /**
     * Who may join the presence channels a pattern matches, and what the others see of them: the member's details, or
     * false to refuse. `channel.presence('rooms.{room}', (user) => ({ id: user.id, name: user.name }))`.
     */
    presence<const Pattern extends string>(
        pattern: Pattern,
        authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => PresenceMember | false | Promise<PresenceMember | false>,
    ): Channels
}

/** A channel authorization file: `routes/channels.ts`. */
export type ChannelFile = (channels: Channels) => void

/** Thrown when a channel pattern cannot work, where it is registered. */
export class InvalidChannelPatternError extends MimarError {
    constructor(message: string) {
        super('E_INVALID_CHANNEL_PATTERN', message)
    }
}

type Authorize = (user: AuthUser, params: Readonly<Record<string, string>>) => unknown

interface Entry {
    readonly kind: 'private' | 'presence'
    readonly pattern: string
    readonly names: readonly string[]
    readonly regex: RegExp
    readonly authorize: Authorize
}

/** The pattern a channel matched, its parameters and its callback. */
export interface ChannelMatch {
    readonly kind: 'private' | 'presence'
    readonly pattern: string
    readonly params: Readonly<Record<string, string>>
    readonly authorize: Authorize
}

/** The application's channel patterns, in the order they were registered. */
export class ChannelRegistry implements Channels {
    readonly #entries: Entry[] = []

    private<const Pattern extends string>(
        pattern: Pattern,
        authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => boolean | Promise<boolean>,
    ): Channels {
        this.#add('private', pattern, authorize as Authorize)
        return this
    }

    presence<const Pattern extends string>(
        pattern: Pattern,
        authorize: (user: AuthUser, params: Readonly<PathParams<Pattern>>) => PresenceMember | false | Promise<PresenceMember | false>,
    ): Channels {
        this.#add('presence', pattern, authorize as Authorize)
        return this
    }

    #add(kind: 'private' | 'presence', pattern: unknown, authorize: unknown): void {
        const helper = `channel.${kind}()`
        if (typeof pattern !== 'string' || pattern === '') {
            throw new InvalidChannelPatternError(
                `${helper} takes the channel's pattern, such as ${helper.slice(0, -1)}'orders.{order}', …).`,
            )
        }
        const prefixed = /^(private-encrypted-|private-|presence-)/.exec(pattern)
        if (prefixed !== null) {
            throw new InvalidChannelPatternError(
                `${helper}: the pattern "${pattern}" is matched without its prefix, which the method says: ${helper.slice(0, -1)}'${pattern.slice(prefixed[1]!.length)}', …).`,
            )
        }
        if (typeof authorize !== 'function') {
            throw new InvalidChannelPatternError(`${helper}: the pattern "${pattern}" needs a callback that decides who may subscribe.`)
        }
        const names: string[] = []
        let source = ''
        let rest = pattern
        while (rest !== '') {
            const open = rest.indexOf('{')
            if (open === -1) {
                source += escapeRegex(rest)
                break
            }
            source += escapeRegex(rest.slice(0, open))
            const close = rest.indexOf('}', open)
            const name = close === -1 ? '' : rest.slice(open + 1, close)
            if (!/^[A-Za-z_]\w*$/.test(name)) {
                throw new InvalidChannelPatternError(
                    `${helper}: the pattern "${pattern}" has a parameter that is not {name}: letters, digits and _, matching up to the next dot.`,
                )
            }
            if (names.includes(name)) throw new InvalidChannelPatternError(`${helper}: the pattern "${pattern}" names {${name}} twice.`)
            names.push(name)
            source += '([^.]+)'
            rest = rest.slice(close + 1)
        }
        if (/[^A-Za-z0-9_\-=@,.;]/.test(pattern.replace(/\{\w+\}/g, ''))) {
            throw new InvalidChannelPatternError(
                `${helper}: the pattern "${pattern}" has characters a channel's name cannot: letters, digits and _ - = @ , . ; only.`,
            )
        }
        if (this.#entries.some((entry) => entry.kind === kind && entry.pattern === pattern)) {
            throw new InvalidChannelPatternError(`${helper}: the pattern "${pattern}" is registered twice.`)
        }
        this.#entries.push({ kind, pattern, names, regex: new RegExp(`^${source}$`), authorize: authorize as Authorize })
    }

    /** The first pattern of the kind that matches the channel's name without its prefix, or null. */
    match(kind: 'private' | 'presence', name: string): ChannelMatch | null {
        for (const entry of this.#entries) {
            if (entry.kind !== kind) continue
            const found = entry.regex.exec(name)
            if (found === null) continue
            const params: Record<string, string> = {}
            entry.names.forEach((param, index) => {
                params[param] = found[index + 1]!
            })
            return { kind, pattern: entry.pattern, params: Object.freeze(params), authorize: entry.authorize }
        }
        return null
    }

    /** The patterns, as `private orders.{order}`, for messages and `about`. */
    patterns(): readonly string[] {
        return this.#entries.map((entry) => `${entry.kind} ${entry.pattern}`)
    }
}

function escapeRegex(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
