// A WebSocket server scaled through Redis, in a process of its own, for the tests to kill. Takes the Redis URL and the
// scaling channel, beats every 200 ms, and prints the port it listens on.
import { createClient } from 'redis'
import type { RedisClient } from '../../../src/redis/index.ts'
import { ReverbServer } from '../../../src/reverb/index.ts'
import { settings, ws } from '../../reverb/helpers.ts'

const [url, channel] = process.argv.slice(2) as [string, string]
const redis = createClient({ url }) as unknown as RedisClient
await redis.connect()
const subscriber = redis.duplicate()
await subscriber.connect()
const server = new ReverbServer({ config: settings(), ws, scaling: { redis, subscriber, channel, heartbeat: 200 } })
const address = await server.listen()
process.stdout.write(`${address.port}\n`)
