// The tracer: spans from the framework's channels, their parents, the W3C trace context in from requests and out
// through the HTTP client and queue payloads, sampling, what spans leave out, and that nothing traces by default.
import assert from 'node:assert/strict'
import diagnostics from 'node:diagnostics_channel'
import { describe, test } from 'node:test'
import { defineProvider } from 'mimarjs'
import { defineCommand } from 'mimarjs/console'
import { db, sql } from 'mimarjs/db'
import { type HttpRequest, json } from 'mimarjs/http'
import { type HttpFake, http } from 'mimarjs/http-client'
import { log } from 'mimarjs/log'
import { defineJob, queue } from 'mimarjs/queue'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import {
    formatTraceparent,
    parseTraceparent,
    type ReadableSpan,
    redactedUrl,
    sanitizedSql,
    type SpanProcessor,
    Tracer,
    tracing,
} from 'mimarjs/tracing'
import { newSpanId, newTraceId } from '../../src/tracing/context.ts'
import { setup } from '../fixtures/app/bootstrap.ts'

const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'
const parentId = '00f067aa0ba902b7'

const Lookup = defineJob({
    name: 'lookup',
    async handle(payload: { order: number }) {
        await db.select(sql`select ${payload.order} as id`)
    },
})

const Quiet = defineCommand({
    name: 'audit:quiet',
    description: 'Runs until stopped.',
    longRunning: true,
    async run() {
        await db.select(sql`select 1 as one`)
        await tracing.span('inside', async () => {})
    },
})

const application = setup
    .withRouting((routing) => {
        routing.api((route) => {
            route.get('/orders/{id}', async (request: HttpRequest<{ id: string }>) => {
                const id = request.paramInt('id')
                await db.select(sql`select ${id} as id, 'secret' as note`)
                await http.get(`https://api.test/charges?card=4242&order=${id}`)
                log.info('looked up')
                return json({ id })
            })
            route.post('/orders/{id}', async (request: HttpRequest<{ id: string }>) => {
                await Lookup.dispatch({ order: request.paramInt('id') })
                return json({ queued: true })
            })
            route.get('/broken', async () => {
                await db.select(sql`select * from nowhere`)
                return json({})
            })
        })
    })
    .create()

interface Traced {
    readonly app: TestApplication
    readonly spans: ReadableSpan[]
    readonly outgoing: HttpFake
}

/** A test application whose spans are collected, as a provider's processor receives them. */
async function traced(env: Record<string, string> = {}, processor?: SpanProcessor): Promise<Traced> {
    const spans: ReadableSpan[] = []
    const app = await createTestApp(application, {
        env: { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', CACHE_STORE: 'memory', ...env },
        register: (registrar) => {
            registrar.add(Lookup, Quiet)
            registrar.tracing().processor(processor ?? { onEnd: (span) => void spans.push(span) })
        },
    })
    const outgoing = await app.app.scope(async () => http.fake({ 'api.test/*': http.response({ paid: true }) }))
    return { app, spans, outgoing }
}

async function within(env: Record<string, string>, body: (traced: Traced) => Promise<void>): Promise<void> {
    const instance = await traced(env)
    try {
        await body(instance)
    } finally {
        await instance.app.app.close()
    }
}

function named(spans: readonly ReadableSpan[], name: string): ReadableSpan {
    const found = spans.find((span) => span.name === name)
    assert.ok(found, `no span named "${name}": ${spans.map((span) => span.name).join(', ')}`)
    return found
}

/** The trace context the HTTP client sent with its one request. */
function sent(outgoing: HttpFake): { traceparent: string | null; tracestate: string | null } {
    const [request] = outgoing.sent()
    assert.ok(request, 'the client sent a request')
    return { traceparent: request.headers.get('traceparent'), tracestate: request.headers.get('tracestate') }
}

describe('the W3C trace context', () => {
    test('traceparent is parsed as the specification says, and anything else is ignored', () => {
        assert.deepEqual(parseTraceparent(`00-${traceId}-${parentId}-01`, 'vendor=1'), {
            traceId,
            spanId: parentId,
            sampled: true,
            traceState: 'vendor=1',
        })
        assert.equal(parseTraceparent(`00-${traceId}-${parentId}-00`)?.sampled, false)
        // A later version may add fields; this one may not.
        assert.equal(parseTraceparent(`01-${traceId}-${parentId}-01-more`)?.traceId, traceId)
        for (const invalid of [
            null,
            '',
            `00-${traceId}-${parentId}-01-more`,
            `ff-${traceId}-${parentId}-01`,
            `00-${'0'.repeat(32)}-${parentId}-01`,
            `00-${traceId}-${'0'.repeat(16)}-01`,
            `00-${traceId.toUpperCase()}-${parentId}-01`,
            `00-${traceId}-${parentId}`,
        ]) {
            assert.equal(parseTraceparent(invalid), null, String(invalid))
        }
        assert.equal(
            parseTraceparent(`00-${traceId}-${parentId}-01`, 'x'.repeat(513))?.traceState,
            null,
            'a tracestate past 512 characters is dropped',
        )
    })

    test('ids are random lowercase hex, never all zeros, and format back', () => {
        assert.match(newTraceId(), /^[0-9a-f]{32}$/)
        assert.match(newSpanId(), /^[0-9a-f]{16}$/)
        assert.notEqual(newTraceId(), newTraceId())
        assert.equal(formatTraceparent({ traceId, spanId: parentId, sampled: false, traceState: null }), `00-${traceId}-${parentId}-00`)
    })

    test('spans leave out data: SQL literals, query-string values and credentials', () => {
        assert.equal(
            sanitizedSql(`select * from "users" where email = 'ada@example.com' and id = 42 and code = $1 and n = -1.5e3`),
            'select * from "users" where email = ? and id = ? and code = $1 and n = ?',
        )
        assert.equal(sanitizedSql(`insert into notes (body) values ('it''s', X'0F')`), 'insert into notes (body) values (?, ?)')
        assert.equal(
            redactedUrl('https://ada:secret@api.test/charges?card=4242&x=1#top'),
            'https://api.test/charges?card=REDACTED&x=REDACTED',
        )
    })
})

describe('the tracer', () => {
    test('nothing is traced without an endpoint or a processor, or with OTEL_SDK_DISABLED', async () => {
        for (const env of [{}, { OTEL_SDK_DISABLED: 'true', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318' }]) {
            const app = await createTestApp(application, { env: { LOG_CHANNEL: 'null', ...env } })
            try {
                assert.equal(app.app.container.has(Tracer), false)
                assert.equal(diagnostics.tracingChannel('mimar:tracing.span').hasSubscribers, false)
                await app.get('/items/1')
                assert.equal(await app.app.scope(async () => tracing.traceparent()), null)
            } finally {
                await app.app.close()
            }
        }
    })

    test("a request with a traceparent continues the caller's trace; its query and outgoing call are its children", async () => {
        await within({}, async ({ app, spans, outgoing }) => {
            const response = await app.get('/api/orders/7', {
                headers: { traceparent: `00-${traceId}-${parentId}-01`, tracestate: 'vendor=1' },
            })
            response.assertOk()
            const server = named(spans, 'GET /api/orders/{id}')
            assert.equal(server.kind, 'server')
            assert.equal(server.traceId, traceId)
            assert.equal(server.parentSpanId, parentId)
            assert.equal(server.remoteParent, true)
            assert.equal(server.traceState, 'vendor=1')
            assert.equal(server.attributes['http.route'], '/api/orders/{id}')
            assert.equal(server.attributes['http.request.method'], 'GET')
            assert.equal(server.attributes['http.response.status_code'], 200)
            assert.equal(server.status.code, 'unset')

            const query = named(spans, 'SELECT')
            assert.equal(query.kind, 'client')
            assert.equal(query.parentSpanId, server.spanId)
            assert.equal(query.traceId, traceId)
            assert.equal(query.attributes['db.system.name'], 'sqlite')
            assert.equal(query.attributes['db.query.text'], 'select ? as id, ? as note')
            assert.equal(query.attributes['db.response.returned_rows'], 1)

            const call = named(spans, 'GET')
            assert.equal(call.kind, 'client')
            assert.equal(call.parentSpanId, server.spanId)
            assert.equal(call.attributes['url.full'], 'https://api.test/charges?card=REDACTED&order=REDACTED')
            assert.equal(call.attributes['server.address'], 'api.test')
            assert.equal(call.attributes['http.response.status_code'], 200)
            assert.deepEqual(sent(outgoing), { traceparent: `00-${traceId}-${call.spanId}-01`, tracestate: 'vendor=1' })
            assert.ok(spans.indexOf(server) > spans.indexOf(call), 'children end before their parent')
        })
    })

    test('a request without a traceparent, or with one that is not valid, starts a trace', async () => {
        await within({}, async ({ app, spans }) => {
            await app.get('/api/orders/1')
            await app.get('/api/orders/2', { headers: { traceparent: 'nonsense' } })
            const servers = spans.filter((span) => span.kind === 'server')
            assert.equal(servers.length, 2)
            for (const server of servers) {
                assert.equal(server.parentSpanId, null)
                assert.equal(server.remoteParent, false)
                assert.notEqual(server.traceId, traceId)
            }
            assert.notEqual(servers[0]!.traceId, servers[1]!.traceId)
        })
    })

    test('a job carries the trace in its payload: its attempt in the worker is a child of the span that dispatched it', async () => {
        await within({ QUEUE_CONNECTION: 'database' }, async ({ app, spans }) => {
            await app.app.scope(() => queue.createTables())
            spans.length = 0
            await app.post('/api/orders/7', { headers: { traceparent: `00-${traceId}-${parentId}-01` } })
            const server = named(spans, 'POST /api/orders/{id}')
            await app.work({ stopWhenEmpty: true })
            const job = named(spans, 'lookup')
            assert.equal(job.kind, 'consumer')
            assert.equal(job.traceId, traceId)
            assert.equal(job.parentSpanId, server.spanId)
            assert.equal(job.remoteParent, true)
            assert.equal(job.attributes['messaging.destination.name'], 'default')
            assert.equal(job.attributes['mimar.job.outcome'], 'done')
            const query = spans.find((span) => span.name === 'SELECT' && span.parentSpanId === job.spanId)
            assert.ok(query, "the job's query is the job's child")
        })
    })

    test("sampling: always_off records nothing and still passes the trace on, unsampled; by default a caller's choice is kept", async () => {
        await within({ OTEL_TRACES_SAMPLER: 'always_off' }, async ({ app, spans, outgoing }) => {
            await app.get('/api/orders/7', { headers: { traceparent: `00-${traceId}-${parentId}-01` } })
            assert.equal(spans.length, 0)
            assert.match(sent(outgoing).traceparent ?? '', new RegExp(`^00-${traceId}-[0-9a-f]{16}-00$`))
        })
        await within({}, async ({ app, spans, outgoing }) => {
            await app.get('/api/orders/7', { headers: { traceparent: `00-${traceId}-${parentId}-00` } })
            assert.equal(spans.length, 0, 'a caller that does not record the trace is followed')
            assert.match(sent(outgoing).traceparent ?? '', /-00$/)
        })
    })

    test('traceidratio keeps the share of traces OTEL_TRACES_SAMPLER_ARG says, by trace id, the same way in every service', async () => {
        await within({ OTEL_TRACES_SAMPLER: 'traceidratio', OTEL_TRACES_SAMPLER_ARG: '0.5' }, async ({ app, spans }) => {
            const low = `${'a'.repeat(18)}00000000000001`
            const high = `${'a'.repeat(18)}ffffffffffffff`
            await app.get('/items/1', { headers: { traceparent: `00-${low}-${parentId}-00` } })
            await app.get('/items/2', { headers: { traceparent: `00-${high}-${parentId}-01` } })
            assert.deepEqual(
                spans.map((span) => span.traceId),
                [low],
            )
        })
    })

    test('the health route and long-running commands are not traced; other commands are', async () => {
        await within({}, async ({ app, spans }) => {
            await app.get('/up')
            assert.equal(spans.length, 0)
            const quiet = await app.command('audit:quiet')
            assert.equal(quiet.exitCode, 0, quiet.errorOutput)
            assert.deepEqual(
                spans.map((span) => [span.name, span.parentSpanId]),
                [['inside', null]],
                'the long-running command has no span: its query has no parent and is left out, its own span starts a trace',
            )
            spans.length = 0
            await app.command('greet', ['Ada'])
            assert.deepEqual(
                spans.map((span) => [span.name, span.attributes['process.exit.code']]),
                [['greet', 0]],
            )
        })
    })

    test('log lines in a trace carry its ids', async () => {
        await within({}, async ({ app, spans }) => {
            const logs = await app.app.scope(async () => log.fake())
            await app.get('/api/orders/7')
            const server = named(spans, 'GET /api/orders/{id}')
            const line = logs.records.find((record) => record.message === 'looked up')
            assert.ok(line)
            assert.equal(line.scope.trace_id, server.traceId)
            assert.equal(line.scope.span_id, server.spanId)
        })
    })

    test('a failed query is described by its code, never by its message, and fails the request it was in', async () => {
        await within({}, async ({ app, spans }) => {
            const response = await app.get('/api/broken')
            assert.equal(response.status, 500)
            const query = named(spans, 'SELECT nowhere')
            assert.equal(query.status.code, 'error')
            assert.doesNotMatch(query.status.message ?? '', /nowhere/)
            assert.match(query.status.message ?? '', /^database error/)
            const server = named(spans, 'GET /api/broken')
            assert.deepEqual(server.status, { code: 'error', message: 'HTTP 500' })
            assert.equal(server.attributes['error.type'], '500')
        })
    })

    test('tracing.span() makes a child span with the attributes given and set on it; a failure keeps its message', async () => {
        await within({}, async ({ app, spans }) => {
            await app.app.scope(async () => {
                assert.equal(tracing.current(), null)
                const outer = await tracing.span('import', { rows: 3, empty: null }, async (span) => {
                    span.setAttribute('imported', 2)
                    const inner = await tracing.span('row', async () => tracing.current())
                    assert.equal(tracing.traceparent(), formatTraceparent({ ...tracing.current()!, traceState: null }))
                    return { span: span.spanId, inner }
                })
                await assert.rejects(
                    tracing.span('explode', () => {
                        throw new Error('the import broke')
                    }),
                    /the import broke/,
                )
                const parent = named(spans, 'import')
                assert.equal(parent.spanId, outer.span)
                assert.deepEqual(parent.attributes, { rows: 3, imported: 2 })
                assert.equal(named(spans, 'row').parentSpanId, parent.spanId)
                assert.equal(outer.inner?.spanId, named(spans, 'row').spanId)
                assert.deepEqual(named(spans, 'explode').status, { code: 'error', message: 'the import broke' })
            })
        })
    })

    test('a processor that throws never breaks the work it traces', async () => {
        const instance = await traced(
            {},
            {
                onStart() {
                    throw new Error('the processor broke')
                },
                onEnd() {
                    throw new Error('the processor broke')
                },
            },
        )
        try {
            const logs = await instance.app.app.scope(async () => log.fake())
            ;(await instance.app.get('/api/orders/7')).assertOk()
            logs.assertLogged('error', /the processor broke/)
        } finally {
            await instance.app.app.close()
        }
    })

    test('a provider registers processors, and withoutExporter() turns the OTLP exporter off', async () => {
        const seen: string[] = []
        const app = await createTestApp(
            setup
                .withProviders([
                    defineProvider({
                        name: 'bridge',
                        register: (registrar) =>
                            void registrar
                                .tracing()
                                .withoutExporter()
                                .processor({ onEnd: (span) => void seen.push(span.name) }),
                    }),
                ])
                .create(),
            { env: { LOG_CHANNEL: 'null', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9' } },
        )
        try {
            await app.get('/items/1')
            assert.deepEqual(seen, ['GET /items/{id}'])
        } finally {
            await app.app.close()
        }
        assert.equal(diagnostics.tracingChannel('mimar:http.request').hasSubscribers, false, 'the channels are free once the tracer stops')
    })
})
