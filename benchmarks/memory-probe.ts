// Preloaded into a benchmark server (`node --expose-gc --import ./memory-probe.ts …`) started with an IPC channel: it
// answers the harness's `memory` message with the process's memory after a full garbage collection. The channel does
// not keep the server running.
const gc = (globalThis as { gc?: () => void }).gc

process.on('message', (message) => {
    if (message !== 'memory') return
    gc?.()
    process.send?.(process.memoryUsage())
})
;(process.channel as { unref?: () => void } | undefined)?.unref?.()
