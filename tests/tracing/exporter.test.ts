// The OTLP exporter: the JSON it sends, batching, the bounded queue, failures and flushing; and the tracing settings
// read from OpenTelemetry's standard variables.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { createEnv } from '../../src/env/index.ts'
import { frameworkConfig } from '../../src/config/sections.ts'
import { encodeSpans, OtlpExporter, type OtlpExporterOptions, Span } from 'mimarjs/tracing'

const resource = { 'service.name': 'shop' }
const scope = { name: 'mimarjs', version: '0.0.0' }

function ended(name: string, init: Partial<ConstructorParameters<typeof Span>[0]> = {}, before?: (span: Span) => void): Span {
    const span = new Span({
        name,
        kind: 'internal',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
        sampled: true,
        traceState: null,
        parentSpanId: null,
        remoteParent: false,
        ...init,
    })
    before?.(span)
    span.end()
    return span
}

interface Post {
    readonly url: string
    readonly headers: Record<string, string>
    readonly names: string[]
}

/** A collector: records each export, and answers with `status` (or what `answer` says). */
function collector(answer: (post: Post) => number | Promise<number> = () => 200) {
    const posts: Post[] = []
    const fetch = (async (url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as {
            resourceSpans: { scopeSpans: { spans: { name: string }[] }[] }[]
        }
        const post: Post = {
            url,
            headers: init.headers as Record<string, string>,
            names: body.resourceSpans[0]!.scopeSpans[0]!.spans.map((span) => span.name),
        }
        posts.push(post)
        const status = await answer(post)
        return new Response(null, { status })
    }) as unknown as typeof globalThis.fetch
    return { posts, fetch }
}

function exporter(options: Partial<OtlpExporterOptions> & Pick<OtlpExporterOptions, 'fetch'>, warnings: string[] = []): OtlpExporter {
    return new OtlpExporter({
        endpoint: 'http://collector.test/v1/traces',
        resource,
        scope,
        delay: 60_000,
        warn: (message) => void warnings.push(message),
        ...options,
    })
}

describe('the OTLP/JSON body', () => {
    test("spans are encoded as OTLP's JSON mapping says: hex ids, numeric kinds, nanoseconds and integers as strings", () => {
        const span = ended('GET /orders/{id}', { kind: 'server', parentSpanId: 'b7ad6b7169203331', traceState: 'vendor=1' }, (open) =>
            open.setAttributes({ 'http.response.status_code': 200, ratio: 0.5, cached: false, tags: ['a', 'b'] }),
        )
        const failed = ended('SELECT', { kind: 'client' }, (open) => open.fail('database error 23505', '23505'))
        failed.setAttribute('late', true)
        const body = encodeSpans(resource, scope, [span, failed]) as {
            resourceSpans: [{ resource: unknown; scopeSpans: [{ scope: unknown; spans: Record<string, unknown>[] }] }]
        }
        const [{ resource: encodedResource, scopeSpans }] = body.resourceSpans
        assert.deepEqual(encodedResource, { attributes: [{ key: 'service.name', value: { stringValue: 'shop' } }] })
        assert.deepEqual(scopeSpans[0].scope, scope)
        const [first, second] = scopeSpans[0].spans
        assert.equal(first!.traceId, '4bf92f3577b34da6a3ce929d0e0e4736')
        assert.equal(first!.parentSpanId, 'b7ad6b7169203331')
        assert.equal(first!.traceState, 'vendor=1')
        assert.equal(first!.kind, 2)
        assert.match(first!.startTimeUnixNano as string, /^\d{19}$/)
        assert.ok(BigInt(first!.endTimeUnixNano as string) >= BigInt(first!.startTimeUnixNano as string))
        assert.deepEqual(first!.attributes, [
            { key: 'http.response.status_code', value: { intValue: '200' } },
            { key: 'ratio', value: { doubleValue: 0.5 } },
            { key: 'cached', value: { boolValue: false } },
            { key: 'tags', value: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }] } } },
        ])
        assert.deepEqual(first!.status, {})
        assert.equal('parentSpanId' in second!, false)
        assert.equal(second!.kind, 3)
        assert.deepEqual(second!.status, { code: 2, message: 'database error 23505' })
        assert.deepEqual(second!.attributes, [{ key: 'error.type', value: { stringValue: '23505' } }], 'an ended span does not change')
    })
})

describe('the exporter', () => {
    test('sends a batch as soon as it is full, the rest after the delay, as JSON with the configured headers', async () => {
        const { posts, fetch } = collector()
        const otlp = exporter({ fetch, maxBatch: 2, delay: 30, headers: { authorization: 'Bearer key' } })
        for (const name of ['a', 'b', 'c']) otlp.onEnd(ended(name))
        await delay(0)
        assert.deepEqual(
            posts.map((post) => post.names),
            [['a', 'b']],
        )
        assert.equal(posts[0]!.url, 'http://collector.test/v1/traces')
        assert.deepEqual(posts[0]!.headers, { authorization: 'Bearer key', 'content-type': 'application/json' })
        await delay(80)
        assert.deepEqual(
            posts.map((post) => post.names),
            [['a', 'b'], ['c']],
        )
        assert.equal(otlp.exported, 3)
        assert.equal(otlp.waiting, 0)
    })

    test('flush() sends everything waiting, in batches, and resolves when the collector has answered', async () => {
        const { posts, fetch } = collector(async () => {
            await delay(10)
            return 200
        })
        const otlp = exporter({ fetch, maxBatch: 2 })
        for (const name of ['a', 'b', 'c', 'd', 'e']) otlp.onEnd(ended(name))
        await otlp.flush()
        assert.deepEqual(
            posts.map((post) => post.names),
            [['a', 'b'], ['c', 'd'], ['e']],
        )
        assert.equal(otlp.exported, 5)
    })

    test('its queue is bounded: past it the oldest spans are dropped and counted, with one warning until it recovers', async () => {
        const warnings: string[] = []
        const { posts, fetch } = collector()
        const otlp = exporter({ fetch, maxQueue: 3, maxBatch: 10 }, warnings)
        for (const name of ['a', 'b', 'c', 'd', 'e']) otlp.onEnd(ended(name))
        assert.equal(otlp.dropped, 2)
        assert.equal(otlp.waiting, 3)
        assert.deepEqual(warnings, ['Tracing is dropping spans: more ended than the collector took in time.'])
        await otlp.flush()
        assert.deepEqual(
            posts.map((post) => post.names),
            [['c', 'd', 'e']],
        )
    })

    test('a collector that fails or does not answer in time loses that batch, with one warning per run of failures', async () => {
        const warnings: string[] = []
        let status = 503
        const { posts, fetch } = collector(() => status)
        const otlp = exporter({ fetch }, warnings)
        otlp.onEnd(ended('a'))
        await otlp.flush()
        otlp.onEnd(ended('b'))
        await otlp.flush()
        assert.deepEqual(warnings, ['Tracing could not export spans: they were dropped.'])
        status = 200
        otlp.onEnd(ended('c'))
        await otlp.flush()
        status = 500
        otlp.onEnd(ended('d'))
        await otlp.flush()
        assert.equal(warnings.length, 2, 'a new run of failures warns again')
        assert.equal(posts.length, 4)
        assert.equal(otlp.exported, 1)

        const hanging = exporter(
            {
                timeout: 20,
                fetch: ((_url: string, init: RequestInit) =>
                    new Promise((_resolve, reject) => {
                        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
                    })) as unknown as typeof globalThis.fetch,
            },
            warnings,
        )
        hanging.onEnd(ended('e'))
        await hanging.flush()
        assert.equal(warnings.length, 3)
    })

    test('close() sends what waits, and later spans are ignored', async () => {
        const { posts, fetch } = collector()
        const otlp = exporter({ fetch })
        otlp.onEnd(ended('a'))
        await otlp.close()
        otlp.onEnd(ended('b'))
        await otlp.flush()
        assert.deepEqual(
            posts.map((post) => post.names),
            [['a']],
        )
    })
})

describe('the tracing settings', () => {
    const tracing = (values: Record<string, string>) => {
        const { config, problems } = frameworkConfig(createEnv({ APP_NAME: 'Shop', ...values }))
        return { tracing: config.tracing, problems: problems.map((problem) => problem.message) }
    }

    test('are off by default, and follow the OpenTelemetry variables', () => {
        assert.deepEqual(tracing({}).tracing, {
            endpoint: null,
            headers: {},
            disabled: false,
            serviceName: 'Shop',
            resource: {},
            sampler: 'parentbased_traceidratio',
            ratio: 1,
            delay: 5000,
            maxQueue: 2048,
            maxBatch: 512,
            timeout: 10_000,
        })
        const set = tracing({
            OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.example.com/',
            OTEL_EXPORTER_OTLP_HEADERS: 'api-key=abc%20def, x-team = shop',
            OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'api-key=traces',
            OTEL_RESOURCE_ATTRIBUTES: 'service.name=from-resource,deployment.environment.name=staging',
            OTEL_TRACES_SAMPLER: 'traceidratio',
            OTEL_TRACES_SAMPLER_ARG: '0.25',
            OTEL_BSP_SCHEDULE_DELAY: '1000',
            OTEL_EXPORTER_OTLP_TIMEOUT: '3000',
        })
        assert.deepEqual(set.problems, [])
        assert.equal(set.tracing.endpoint, 'https://otlp.example.com/v1/traces')
        assert.deepEqual(set.tracing.headers, { 'api-key': 'traces', 'x-team': 'shop' })
        assert.equal(set.tracing.serviceName, 'from-resource')
        assert.equal(set.tracing.resource['deployment.environment.name'], 'staging')
        assert.equal(set.tracing.sampler, 'traceidratio')
        assert.equal(set.tracing.ratio, 0.25)
        assert.equal(set.tracing.delay, 1000)
        assert.equal(set.tracing.timeout, 3000)
        assert.equal(
            tracing({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://localhost:4318/custom' }).tracing.endpoint,
            'http://localhost:4318/custom',
        )
        assert.equal(tracing({ OTEL_SERVICE_NAME: 'api', OTEL_RESOURCE_ATTRIBUTES: 'service.name=x' }).tracing.serviceName, 'api')
        assert.equal(tracing({ OTEL_EXPORTER_OTLP_HEADERS: 'api-key=abc%20def' }).tracing.headers['api-key'], 'abc def')
    })

    test('settings that cannot work are startup problems', () => {
        assert.deepEqual(
            tracing({
                OTEL_EXPORTER_OTLP_ENDPOINT: 'not a url',
                OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc',
                OTEL_TRACES_SAMPLER_ARG: '2',
                OTEL_BSP_MAX_QUEUE_SIZE: '0',
            }).problems,
            [
                'The tracing endpoint "not a url/v1/traces" is not a URL. Use the collector\'s address, such as http://localhost:4318.',
                'OTEL_EXPORTER_OTLP_PROTOCOL is "grpc", but Mimar exports spans as OTLP over HTTP with JSON. Remove the variable, or set it to http/json, and point the endpoint at the collector\'s HTTP port (4318).',
                'OTEL_TRACES_SAMPLER_ARG is 2. It is the share of traces to keep: a number from 0 to 1, such as 0.1.',
                'OTEL_BSP_MAX_QUEUE_SIZE is 0. Use a whole number above 0.',
            ],
        )
        const env = createEnv({ OTEL_TRACES_SAMPLER: 'jaeger_remote' })
        frameworkConfig(env)
        assert.match(env.problems()[0]?.message ?? '', /OTEL_TRACES_SAMPLER/)
    })
})
