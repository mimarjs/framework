// The OpenTelemetry bridge, as its guide shows it, against the real SDK: the framework's spans become the SDK's, with
// the same parents, kinds, attributes and status, and the ids the SDK made pass on to other services.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import * as otel from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { defineProvider } from 'mimarjs'
import { db, sql } from 'mimarjs/db'
import { type HttpRequest, json } from 'mimarjs/http'
import { http } from 'mimarjs/http-client'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { openTelemetry, tracing } from 'mimarjs/tracing'
import { setup } from '../fixtures/app/bootstrap.ts'

const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'
const parentId = '00f067aa0ba902b7'

function sdk() {
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    return { exporter, provider }
}

async function bridged(tracer?: otel.Tracer): Promise<TestApplication> {
    // The provider of the guide: the SDK exports, so the framework's own exporter is off.
    const telemetry = defineProvider({
        name: 'telemetry',
        register(app) {
            app.tracing()
                .withoutExporter()
                .processor(tracer === undefined ? openTelemetry(otel) : openTelemetry(otel, tracer))
        },
    })
    const application = setup
        .withProviders([telemetry])
        .withRouting((routing) => {
            routing.api((route) => {
                route.get('/orders/{id}', async (request: HttpRequest<{ id: string }>) => {
                    await db.select(sql`select ${request.paramInt('id')} as id`)
                    await http.get('https://api.test/charges')
                    return json({ ok: true })
                })
                route.get('/broken', () => {
                    throw new Error('the handler broke')
                })
            })
        })
        .create()
    const app = await createTestApp(application, {
        env: { LOG_CHANNEL: 'null', DB_CONNECTION: 'sqlite', DB_DATABASE: ':memory:', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9' },
    })
    await app.app.scope(async () => http.fake({ 'api.test/*': http.response({ paid: true }) }))
    return app
}

describe('the OpenTelemetry bridge', () => {
    test("each span becomes an SDK span under its parent's, and the trace passes on with the SDK's ids", async () => {
        const { exporter, provider } = sdk()
        const app = await bridged(provider.getTracer('mimarjs'))
        try {
            const response = await app.get('/api/orders/7', { headers: { traceparent: `00-${traceId}-${parentId}-01` } })
            response.assertOk()
            const outgoing = await app.app.scope(async () => http.fake().sent())
            const spans = exporter.getFinishedSpans()
            const byName = (name: string) => {
                const found = spans.find((span) => span.name === name)
                assert.ok(found, `no SDK span "${name}": ${spans.map((span) => span.name).join(', ')}`)
                return found
            }
            const server = byName('GET /api/orders/{id}')
            const query = byName('SELECT')
            const call = byName('GET')
            assert.equal(server.kind, otel.SpanKind.SERVER)
            assert.equal(query.kind, otel.SpanKind.CLIENT)
            for (const span of [server, query, call]) assert.equal(span.spanContext().traceId, traceId)
            assert.equal(server.parentSpanContext?.spanId, parentId)
            assert.equal(server.parentSpanContext?.isRemote, true)
            assert.equal(query.parentSpanContext?.spanId, server.spanContext().spanId)
            assert.equal(call.parentSpanContext?.spanId, server.spanContext().spanId)
            assert.equal(server.attributes['http.route'], '/api/orders/{id}')
            assert.equal(query.attributes['db.query.text'], 'select ? as id')
            assert.equal(server.status.code, otel.SpanStatusCode.UNSET)
            assert.equal(outgoing[0]?.headers.get('traceparent'), `00-${traceId}-${call.spanContext().spanId}-01`)
        } finally {
            await app.app.close()
            await provider.shutdown()
        }
    })

    test("a failure is the SDK span's error status; without a tracer given, the global provider's is used", async () => {
        const { exporter, provider } = sdk()
        assert.ok(otel.trace.setGlobalTracerProvider(provider))
        const app = await bridged()
        try {
            await app.get('/api/broken')
            await app.app.scope(() =>
                tracing.span('import rows', { rows: 2 }, async (span) => {
                    span.setAttribute('imported', 2)
                }),
            )
            const [broken, imported] = exporter.getFinishedSpans()
            assert.equal(broken?.name, 'GET /api/broken')
            assert.deepEqual(broken?.status, { code: otel.SpanStatusCode.ERROR, message: 'HTTP 500' })
            assert.equal(broken?.instrumentationScope.name, 'mimarjs')
            assert.equal(imported?.name, 'import rows')
            assert.equal(imported?.parentSpanContext, undefined, 'a span outside a trace starts one')
            assert.deepEqual(imported?.attributes, { rows: 2, imported: 2 })
        } finally {
            await app.app.close()
            otel.trace.disable()
            await provider.shutdown()
        }
    })
})
