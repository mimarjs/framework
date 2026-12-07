// One connected trace, as a collector receives it: a request that queries, caches, dispatches a job, sends mail and
// calls an API, and the job's attempt in the worker. Against an OTLP collector in this process, and, when
// TEST_OTLP_URL and TEST_JAEGER_URL are set (CI runs Jaeger), against Jaeger, read back through its query API.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { cache } from 'mimarjs/cache'
import { db, sql } from 'mimarjs/db'
import { type HttpRequest, json } from 'mimarjs/http'
import { http } from 'mimarjs/http-client'
import { defineMail, mail, mailLayout } from 'mimarjs/mail'
import { defineJob, queue } from 'mimarjs/queue'
import { createTestApp } from 'mimarjs/testing'
import { html } from 'mimarjs/view'
import { setup } from '../fixtures/app/bootstrap.ts'

const Receipt = defineMail({ name: 'receipt', subject: 'Your order', view: () => mailLayout(html`<p>Thank you.</p>`) })

const Fulfil = defineJob({
    name: 'orders.fulfil',
    async handle(payload: { order: number }) {
        await db.select(sql`select ${payload.order} as id`)
        await cache.forget(`order:${payload.order}`)
    },
})

const application = setup
    .withRouting((routing) => {
        routing.api((route) => {
            route.post('/orders/{id}', async (request: HttpRequest<{ id: string }>) => {
                const id = request.paramInt('id')
                const [order] = await db.select(sql`select ${id} as id`)
                await cache.remember(`order:${id}`, '1 minute', () => order)
                await Fulfil.dispatch({ order: id })
                await mail.to('ada@example.com').send(Receipt.with())
                await http.post('https://payments.test/charges', { json: { order: id } })
                return json({ placed: id }, 201)
            })
        })
    })
    .create()

interface ReceivedSpan {
    readonly traceId: string
    readonly spanId: string
    readonly parentSpanId?: string
    readonly name: string
    readonly kind: number
    readonly status: { code?: number }
}

/** An OTLP/HTTP collector that keeps what it receives. */
async function collector() {
    const spans: ReceivedSpan[] = []
    const resources: Record<string, unknown>[] = []
    const server = createServer((request, response) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => {
            assert.equal(request.url, '/v1/traces')
            assert.equal(request.headers['content-type'], 'application/json')
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                resourceSpans: {
                    resource: { attributes: { key: string; value: Record<string, unknown> }[] }
                    scopeSpans: { spans: ReceivedSpan[] }[]
                }[]
            }
            for (const group of body.resourceSpans) {
                resources.push(Object.fromEntries(group.resource.attributes.map(({ key, value }) => [key, Object.values(value)[0]])))
                for (const scope of group.scopeSpans) spans.push(...scope.spans)
            }
            response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
        })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    return { endpoint: `http://127.0.0.1:${port}`, spans, resources, close: () => new Promise((resolve) => server.close(resolve)) }
}

/**
 * Places an order and works the queue, exporting to `endpoint`; the application's close sends what waits. Returns the
 * trace's id.
 */
async function placeOrder(endpoint: string, service: string): Promise<string> {
    let traceId: string | null = null
    const app = await createTestApp(application, {
        env: {
            LOG_CHANNEL: 'null',
            DB_CONNECTION: 'sqlite',
            DB_DATABASE: ':memory:',
            CACHE_STORE: 'memory',
            QUEUE_CONNECTION: 'database',
            MAIL_MAILER: 'array',
            MAIL_FROM_ADDRESS: 'shop@example.com',
            OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
            OTEL_SERVICE_NAME: service,
        },
        register: (registrar) => {
            registrar.add(Fulfil)
            registrar.tracing().processor({
                onEnd(span) {
                    if (span.kind === 'server') traceId = span.traceId
                },
            })
        },
    })
    try {
        await app.app.scope(async () => {
            await queue.createTables()
            http.fake({ 'payments.test/*': http.response({ id: 'ch_1' }, 201) })
        })
        ;(await app.post('/api/orders/7')).assertStatus(201)
        const worked = await app.work({ stopWhenEmpty: true })
        assert.equal(worked.processed, 1)
    } finally {
        await app.app.close()
    }
    assert.ok(traceId !== null, 'the request was traced')
    return traceId
}

/** The spans of the request and the job, by name, checked to make one trace whose every span has its parent in it. */
function connected(spans: readonly ReceivedSpan[]) {
    assert.equal(new Set(spans.map((span) => span.traceId)).size, 1, 'one trace')
    const ids = new Set(spans.map((span) => span.spanId))
    const roots = spans.filter((span) => span.parentSpanId === undefined)
    assert.deepEqual(
        roots.map((span) => span.name),
        ['POST /api/orders/{id}'],
        'the request is the only root',
    )
    for (const span of spans) {
        if (span.parentSpanId !== undefined) assert.ok(ids.has(span.parentSpanId), `the parent of ${span.name} is in the trace`)
    }
    const server = roots[0]!
    const job = spans.find((span) => span.name === 'orders.fulfil')
    assert.ok(job, 'the job ran in the trace')
    const children = (parent: ReceivedSpan) =>
        spans
            .filter((span) => span.parentSpanId === parent.spanId)
            .map((span) => span.name)
            .sort()
    return { server, job, children }
}

describe('one connected trace', () => {
    test('a request that queries, caches, dispatches a job, sends mail and calls an API, and the job in the worker', async () => {
        const otlp = await collector()
        try {
            await placeOrder(otlp.endpoint, 'shop')
            const { server, job, children } = connected(otlp.spans)
            assert.equal(server.kind, 2)
            assert.equal(job.kind, 5)
            assert.equal(job.parentSpanId, server.spanId, 'the attempt is the child of the request that dispatched it')
            assert.deepEqual(children(server), ['INSERT jobs', 'POST', 'SELECT', 'cache.get', 'cache.put', 'mail.send', 'orders.fulfil'])
            assert.deepEqual(children(job), ['SELECT', 'cache.forget'])
            assert.equal(otlp.spans.length, 10)
            assert.ok(otlp.spans.every((span) => span.status.code === undefined))
            assert.equal(otlp.resources[0]?.['service.name'], 'shop')
            assert.equal(otlp.resources[0]?.['telemetry.sdk.name'], 'mimarjs')
            assert.equal(otlp.resources[0]?.['deployment.environment.name'], 'testing')
        } finally {
            await otlp.close()
        }
    })

    const otlpUrl = process.env.TEST_OTLP_URL
    const jaegerUrl = process.env.TEST_JAEGER_URL
    test('Jaeger receives it as one trace', {
        skip: otlpUrl && jaegerUrl ? false : 'set TEST_OTLP_URL and TEST_JAEGER_URL to send it to Jaeger',
    }, async () => {
        const traceId = await placeOrder(otlpUrl!, `mimar-${randomUUID().slice(0, 8)}`)
        interface JaegerSpan {
            readonly traceID: string
            readonly spanID: string
            readonly operationName: string
            readonly references: { refType: string; spanID: string }[]
        }
        let found: JaegerSpan[] = []
        for (let attempt = 0; attempt < 40 && found.length < 10; attempt++) {
            await delay(250)
            const response = await fetch(`${jaegerUrl}/api/traces/${traceId}`)
            if (!response.ok) continue
            const body = (await response.json()) as { data: { spans: JaegerSpan[] }[] }
            found = body.data.flatMap((trace) => trace.spans)
        }
        const { server, job, children } = connected(
            found.map((span) => {
                const parent = span.references.find((reference) => reference.refType === 'CHILD_OF')
                return {
                    traceId: span.traceID,
                    spanId: span.spanID,
                    ...(parent === undefined ? {} : { parentSpanId: parent.spanID }),
                    name: span.operationName,
                    kind: 0,
                    status: {},
                }
            }),
        )
        assert.equal(server.traceId, traceId)
        assert.equal(job.parentSpanId, server.spanId)
        assert.deepEqual(children(job), ['SELECT', 'cache.forget'])
        assert.equal(found.length, 10)
    })
})
