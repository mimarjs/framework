// Vite's process id goes to storage/vite.pid each time Vite starts, for the tests to see it stop and start again.
import { mkdirSync, writeFileSync } from 'node:fs'

mkdirSync('storage', { recursive: true })
writeFileSync('storage/vite.pid', String(process.pid))

export default {
    clearScreen: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: Number(process.env.VITE_PORT ?? 5173), strictPort: true },
}
