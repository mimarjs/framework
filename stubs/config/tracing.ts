import { defineConfig } from 'mimarjs'

// Where spans are exported, and how they are sampled, from OpenTelemetry's standard variables.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show tracing` prints the values in use, and `npx mimar docs tracing` is the guide.
export default defineConfig('tracing', (tracing, env) => {
    // The framework reads the endpoint, its headers, the service's name and the resource as OpenTelemetry does. No
    // spans are exported until OTEL_EXPORTER_OTLP_TRACES_ENDPOINT or OTEL_EXPORTER_OTLP_ENDPOINT is set (/v1/traces
    // is added to the second). OTEL_EXPORTER_OTLP_HEADERS and OTEL_EXPORTER_OTLP_TRACES_HEADERS hold key=value pairs,
    // and so does OTEL_RESOURCE_ATTRIBUTES. The service's name is OTEL_SERVICE_NAME, the service.name attribute, or
    // APP_NAME.
    tracing.disabled = env.boolean('OTEL_SDK_DISABLED', false)
    tracing.sampler = env.enum(
        'OTEL_TRACES_SAMPLER',
        ['always_on', 'always_off', 'traceidratio', 'parentbased_always_on', 'parentbased_always_off', 'parentbased_traceidratio'],
        'parentbased_traceidratio',
    )
    // The share of traces kept, from 0 to 1.
    tracing.ratio = env.number('OTEL_TRACES_SAMPLER_ARG', 1)

    // The batches spans are exported in: milliseconds between exports, the most spans waiting and the most in one
    // batch.
    tracing.delay = env.number('OTEL_BSP_SCHEDULE_DELAY', 5000)
    tracing.maxQueue = env.number('OTEL_BSP_MAX_QUEUE_SIZE', 2048)
    tracing.maxBatch = env.number('OTEL_BSP_MAX_EXPORT_BATCH_SIZE', 512)
    // How many milliseconds an export may take.
    tracing.timeout = env.number('OTEL_EXPORTER_OTLP_TRACES_TIMEOUT', env.number('OTEL_EXPORTER_OTLP_TIMEOUT', 10_000))

    // Name the deployment in every span:
    // tracing.resource['deployment.environment.name'] = env.string('APP_ENV', 'production')
})
