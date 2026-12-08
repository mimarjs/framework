// Several WebSocket server processes serving as one, through Redis (REVERB_SCALING_ENABLED). Each process keeps its own
// connections; what the others need to know goes through Redis:
//
//   - messages for a channel's subscribers (events, client events, presence joins and leaves) and closing a user's
//     connections, on one pub/sub channel that every process reads;
//   - who is subscribed where, in hashes, so presence member lists, channel counts and the HTTP API's answers cover
//     every process, and a cache channel's latest event for subscribers on any process;
//   - that each process is alive, with a heartbeat. The others remove a process that stops beating, as when it is
//     killed, and tell the browsers which of its presence members left.
//
// The changes run as Lua scripts, so two processes never see a half-made change. They name keys built from their
// arguments, which a single Redis server allows and Redis Cluster does not.
import { randomUUID } from 'node:crypto'
import type { RedisClient } from '../redis/index.ts'
import type { Member } from './protocol.ts'

export interface ReverbScaling {
    /** A Redis client for commands. */
    readonly redis: RedisClient
    /** A second Redis client, which only subscribes, as Redis requires. */
    readonly subscriber: RedisClient
    /** The pub/sub channel, and the prefix of every key (REVERB_SCALING_CHANNEL). */
    readonly channel: string
    /** How often the process says it is alive, in milliseconds. One silent for three beats is presumed gone. Default 5000. */
    readonly heartbeat?: number
}

/** What a message from another process asks this one to do. */
export type BackplaneMessage =
    /** Send `text` to the subscribers of `channel` but the socket `except`. */
    | { readonly kind: 'deliver'; readonly app: string; readonly channel: string; readonly text: string; readonly except: string | null }
    /** Close the connections subscribed to presence channels as the user `user`. */
    | { readonly kind: 'terminate'; readonly app: string; readonly user: string }

/**
 * Reads a message from the pub/sub channel: one a process sent, with the id of the process that sent it, or null for
 * anything else, which is dropped. A process acts only on a message whose fields it can use.
 */
export function readBackplaneMessage(raw: string): (BackplaneMessage & { readonly server: string }) | null {
    let value: unknown
    try {
        value = JSON.parse(raw)
    } catch {
        return null
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
    const { kind, server, app } = value as Record<string, unknown>
    if (typeof server !== 'string' || typeof app !== 'string') return null
    if (kind === 'deliver') {
        const { channel, text, except = null } = value as Record<string, unknown>
        if (typeof channel !== 'string' || typeof text !== 'string' || (except !== null && typeof except !== 'string')) return null
        return { kind, server, app, channel, text, except }
    }
    if (kind === 'terminate') {
        const { user } = value as Record<string, unknown>
        return typeof user === 'string' ? { kind, server, app, user } : null
    }
    return null
}

/** A presence member who left a channel, when the last of their connections did. */
export interface Departure {
    readonly app: string
    readonly channel: string
    readonly member: Member
}

/** What a subscription found: whether it joins as a new member, the channel's members, and a cache channel's event. */
export interface Joined {
    readonly joined: boolean
    /** A presence channel's members in the order they joined; empty while a subscriber names no user. */
    readonly members: readonly Member[]
    /** A cache channel's latest event, or null. */
    readonly cached: string | null
}

/** Removes one subscription; returns the member who left (their stored entry), or ''. */
const leaveFunction = `
local function leave(P, app, name, server, socket)
    local base = P .. ':app:' .. app
    local C = base .. ':channel:' .. name
    local key = redis.call('HGET', C, server .. ':' .. socket)
    if not key then return '' end
    redis.call('HDEL', C, server .. ':' .. socket)
    redis.call('SREM', P .. ':server:' .. server .. ':subscriptions', cjson.encode({app, name, socket}))
    local left = ''
    if key ~= '' and redis.call('HINCRBY', C .. ':users', key, -1) <= 0 then
        redis.call('HDEL', C .. ':users', key)
        if key ~= 'null' then
            left = redis.call('HGET', C .. ':members', key) or ''
            redis.call('HDEL', C .. ':members', key)
        end
    end
    if redis.call('HLEN', C) == 0 then
        redis.call('SREM', base .. ':channels', name)
        redis.call('HDEL', base .. ':cache', name)
        redis.call('DEL', C .. ':users', C .. ':members')
    end
    return left
end

-- Removes every subscription of a process, and the process; returns app, channel, member for each member who left.
local function forget(P, server, apps)
    local S = P .. ':server:' .. server .. ':subscriptions'
    local left = {}
    for _, entry in ipairs(redis.call('SMEMBERS', S)) do
        local subscription = cjson.decode(entry)
        local member = leave(P, subscription[1], subscription[2], server, subscription[3])
        if member ~= '' then
            table.insert(left, subscription[1])
            table.insert(left, subscription[2])
            table.insert(left, member)
        end
    end
    redis.call('DEL', S, P .. ':server:' .. server)
    for _, app in ipairs(apps) do redis.call('HDEL', P .. ':app:' .. app .. ':connections', server) end
    redis.call('SREM', P .. ':servers', server)
    return left
end
`

/**
 * ARGV: prefix, app, channel, server, socket, key ('' on a channel without members, 'null' for a member without a user
 * id, else the user key as JSON), member (JSON), whether the channel caches ('1').
 */
const joinScript = `
local P, app, name, server, socket, key, member, caches = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5], ARGV[6], ARGV[7], ARGV[8]
local base = P .. ':app:' .. app
local C = base .. ':channel:' .. name
local joined = 0
if redis.call('HSETNX', C, server .. ':' .. socket, key) == 1 then
    redis.call('SADD', base .. ':channels', name)
    redis.call('SADD', P .. ':server:' .. server .. ':subscriptions', cjson.encode({app, name, socket}))
    if key ~= '' then
        local count = redis.call('HINCRBY', C .. ':users', key, 1)
        if key == 'null' then
            joined = 1
        elseif count == 1 then
            joined = 1
            redis.call('HSET', C .. ':members', key, redis.call('INCR', P .. ':sequence') .. '\\n' .. member)
        end
    end
end
local cached = ''
if caches == '1' then cached = redis.call('HGET', base .. ':cache', name) or '' end
local members = {}
if key ~= '' and tonumber(redis.call('HGET', C .. ':users', 'null') or '0') == 0 then
    members = redis.call('HVALS', C .. ':members')
end
return {joined, cached, members}
`

/** ARGV: prefix, app, channel, server, socket. */
const leaveScript = `${leaveFunction}
return leave(ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5])
`

/** ARGV: prefix, server, the app ids as JSON. Forgets the server when its heartbeat is gone, or when it is this one. */
const forgetScript = `${leaveFunction}
return forget(ARGV[1], ARGV[2], cjson.decode(ARGV[3]))
`

/** ARGV: prefix, this server, the app ids as JSON. Forgets every other server whose heartbeat is gone. */
const sweepScript = `${leaveFunction}
local P, self, apps = ARGV[1], ARGV[2], cjson.decode(ARGV[3])
local left = {}
for _, server in ipairs(redis.call('SMEMBERS', P .. ':servers')) do
    if server ~= self and redis.call('EXISTS', P .. ':server:' .. server) == 0 then
        for _, value in ipairs(forget(P, server, apps)) do table.insert(left, value) end
    end
end
return left
`

/** ARGV: prefix, app, channel, text. Keeps a cache channel's latest event while the channel has subscribers. */
const cacheScript = `
local base = ARGV[1] .. ':app:' .. ARGV[2]
if redis.call('SISMEMBER', base .. ':channels', ARGV[3]) == 1 then redis.call('HSET', base .. ':cache', ARGV[3], ARGV[4]) end
return 1
`

/** A member as kept in Redis: the order they joined, then the member as JSON. */
function readMember(entry: string): { order: number; member: Member } {
    const at = entry.indexOf('\n')
    return { order: Number(entry.slice(0, at)), member: JSON.parse(entry.slice(at + 1)) as Member }
}

/** The key a subscription is kept under: none on a channel without members, `null` for a member without a user id. */
function memberKey(presence: boolean, member: Member | null): string {
    if (!presence) return ''
    return member?.key === null || member?.key === undefined ? 'null' : JSON.stringify(member.key)
}

/** One process's link to the others: what it tells them, what it asks Redis, and what it hears back. */
export class Backplane {
    /** This process's id among the others. */
    readonly server = randomUUID()
    readonly #redis: RedisClient
    readonly #subscriber: RedisClient
    readonly #prefix: string
    readonly #heartbeat: number
    readonly #apps: readonly string[]
    #timer: ReturnType<typeof setInterval> | null = null
    #beaten = false

    constructor(options: ReverbScaling, apps: readonly string[]) {
        this.#redis = options.redis
        this.#subscriber = options.subscriber
        this.#prefix = options.channel
        this.#heartbeat = options.heartbeat ?? 5000
        this.#apps = apps
    }

    /**
     * Starts listening to the other processes and beating. `receive` gets their messages; `departed` the members of a
     * process that stopped beating; `rejoin` is called when the others presumed this process gone (it stopped beating
     * for too long), so it records its subscriptions again.
     */
    async start(handlers: {
        receive: (message: BackplaneMessage) => void
        departed: (departures: Departure[]) => void
        rejoin: () => void
    }): Promise<void> {
        await this.#subscriber.subscribe(this.#prefix, (text: string) => {
            const message = readBackplaneMessage(text)
            if (message !== null && message.server !== this.server) handlers.receive(message)
        })
        await this.#beat()
        this.#timer = setInterval(() => {
            void this.#beat()
                .then(async (presumedGone) => {
                    if (presumedGone) handlers.rejoin()
                    const departures = await this.#sweep()
                    if (departures.length > 0) handlers.departed(departures)
                })
                .catch(() => {
                    // Redis is unreachable: the next beat tries again.
                })
        }, this.#heartbeat)
        this.#timer.unref()
    }

    /** Stops beating and listening, and forgets this process's subscriptions. Returns the members who left with them. */
    async stop(): Promise<Departure[]> {
        if (this.#timer !== null) clearInterval(this.#timer)
        this.#timer = null
        const left = await this.#eval<string[]>(forgetScript, [this.#prefix, this.server, JSON.stringify(this.#apps)])
        await this.#subscriber.unsubscribe(this.#prefix).catch(() => {})
        return this.#departures(left)
    }

    /** Records a subscription. */
    async join(app: string, channel: string, socket: string, presence: boolean, member: Member | null, caches: boolean): Promise<Joined> {
        const [joined, cached, members] = await this.#eval<[number, string, string[]]>(joinScript, [
            this.#prefix,
            app,
            channel,
            this.server,
            socket,
            memberKey(presence, member),
            member === null ? '' : JSON.stringify(member),
            caches ? '1' : '0',
        ])
        return {
            joined: joined === 1,
            cached: cached === '' ? null : cached,
            members: members
                .map(readMember)
                .sort((a, b) => a.order - b.order)
                .map((entry) => entry.member),
        }
    }

    /** Removes a subscription. Returns the member who left, when it was their last connection to the channel. */
    async leave(app: string, channel: string, socket: string): Promise<Member | null> {
        const left = await this.#eval<string>(leaveScript, [this.#prefix, app, channel, this.server, socket])
        return left === '' ? null : readMember(left).member
    }

    /** Sends a message to the other processes. */
    async send(message: BackplaneMessage): Promise<void> {
        await this.#redis.sendCommand(['PUBLISH', this.#prefix, JSON.stringify({ ...message, server: this.server })])
    }

    /** Keeps a cache channel's latest event, while it has subscribers on any process. */
    async cache(app: string, channel: string, text: string): Promise<void> {
        await this.#eval(cacheScript, [this.#prefix, app, channel, text])
    }

    /** Records how many of this process's connections are subscribed to a channel. */
    async count(app: string, connections: number): Promise<void> {
        await this.#redis.sendCommand(['HSET', this.#key(app, 'connections'), this.server, String(connections)])
    }

    /** The channels with subscribers on any process. */
    async channels(app: string): Promise<string[]> {
        return (await this.#redis.sendCommand<string[]>(['SMEMBERS', this.#key(app, 'channels')])).sort()
    }

    /** How many connections are subscribed to a channel, and how many users to a presence channel, on every process. */
    async counts(app: string, channel: string): Promise<{ subscriptions: number; users: number }> {
        const base = this.#key(app, `channel:${channel}`)
        const [subscriptions, users] = await Promise.all([
            this.#redis.sendCommand<number>(['HLEN', base]),
            this.#redis.sendCommand<number>(['HLEN', `${base}:members`]),
        ])
        return { subscriptions, users }
    }

    /** A presence channel's members, in the order they joined; empty while a subscriber names no user. */
    async members(app: string, channel: string): Promise<Member[]> {
        const base = this.#key(app, `channel:${channel}`)
        const anonymous = await this.#redis.sendCommand<string | null>(['HGET', `${base}:users`, 'null'])
        if (anonymous !== null && Number(anonymous) > 0) return []
        const entries = await this.#redis.sendCommand<string[]>(['HVALS', `${base}:members`])
        return entries
            .map(readMember)
            .sort((a, b) => a.order - b.order)
            .map((entry) => entry.member)
    }

    /** How many connections are subscribed to a channel, across the processes. */
    async subscribed(app: string): Promise<number> {
        const counts = await this.#redis.sendCommand<string[]>(['HVALS', this.#key(app, 'connections')])
        return counts.reduce((total, count) => total + Number(count), 0)
    }

    #key(app: string, name: string): string {
        return `${this.#prefix}:app:${app}:${name}`
    }

    /** Says this process is alive. True when its heartbeat had run out, so the others presumed it gone. */
    async #beat(): Promise<boolean> {
        const key = `${this.#prefix}:server:${this.server}`
        const [previous] = await Promise.all([
            this.#redis.sendCommand<string | null>(['SET', key, '1', 'PX', String(this.#heartbeat * 3), 'GET']),
            this.#redis.sendCommand(['SADD', `${this.#prefix}:servers`, this.server]),
        ])
        const presumedGone = this.#beaten && previous === null
        this.#beaten = true
        return presumedGone
    }

    /** Forgets the processes that stopped beating. Returns the members who left with them. */
    async #sweep(): Promise<Departure[]> {
        return this.#departures(await this.#eval<string[]>(sweepScript, [this.#prefix, this.server, JSON.stringify(this.#apps)]))
    }

    #departures(flat: readonly string[]): Departure[] {
        const departures: Departure[] = []
        for (let at = 0; at + 2 < flat.length; at += 3) {
            departures.push({ app: flat[at]!, channel: flat[at + 1]!, member: readMember(flat[at + 2]!).member })
        }
        return departures
    }

    #eval<T>(script: string, args: readonly string[]): Promise<T> {
        return this.#redis.sendCommand<T>(['EVAL', script, '0', ...args])
    }
}
