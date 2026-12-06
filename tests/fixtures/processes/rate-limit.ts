// One process of the shared rate limit test: a limiter on the file cache store in the directory it is given, which
// takes its attempts at the instant it is given, so that the processes run them at the same time, and prints how many
// were allowed.
import { setTimeout as wait } from 'node:timers/promises'
import { Cache, FileCacheStore } from 'mimarjs/cache'
import { CacheRateLimitStore, RateLimiter } from 'mimarjs/http'
import { TestClock } from 'mimarjs/time'

const [directory, start, key, attempts, perDay] = process.argv.slice(2)
const clock = new TestClock()
const cache = new Cache({ name: 'file', store: new FileCacheStore(directory!, clock), prefix: 'limits:', clock })
const limiter = new RateLimiter({ clock, store: new CacheRateLimitStore(() => cache) })
await wait(Math.max(0, Number(start) - Date.now()))
const results = await Promise.all(Array.from({ length: Number(attempts) }, () => limiter.hit(key!, { perDay: Number(perDay) })))
process.stdout.write(String(results.filter((result) => result.allowed).length))
