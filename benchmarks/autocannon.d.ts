// The part of autocannon's API the harness uses. autocannon ships no type declarations.
declare module 'autocannon' {
    interface Options {
        url: string
        connections?: number
        pipelining?: number
        duration?: number
    }
    interface Histogram {
        average: number
        p50: number
        p99: number
    }
    interface Result {
        requests: Histogram
        latency: Histogram
        errors: number
        non2xx: number
    }
    export default function autocannon(options: Options): Promise<Result>
}
