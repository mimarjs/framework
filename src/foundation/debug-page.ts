// The development error page: what failed, where (the stack with source excerpts), and the request that caused it.
// Shown only for server errors while APP_DEBUG is true. Everything it prints goes through `html`, so it is escaped.
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HttpRequest } from '../http/index.ts'
import { type Html, html } from '../view/index.ts'

interface Frame {
    readonly name: string
    readonly file: string
    readonly line: number
    readonly column: number
    readonly kind: 'application' | 'framework' | 'node'
}

function framesOf(stack: string, basePath: string): Frame[] {
    const frames: Frame[] = []
    for (const line of stack.split('\n').slice(1)) {
        const match = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line)
        if (match === null) continue
        let file = match[2]!
        if (file.startsWith('file://')) {
            try {
                file = fileURLToPath(file)
            } catch {}
        }
        const kind =
            file.startsWith('node:') || !isAbsolute(file)
                ? 'node'
                : file.startsWith(basePath) && !/[\\/]node_modules[\\/]/.test(file)
                  ? 'application'
                  : 'framework'
        frames.push({ name: match[1] ?? '(anonymous)', file, line: Number(match[3]), column: Number(match[4]), kind })
    }
    return frames
}

async function excerpt(frame: Frame): Promise<Html | null> {
    if (frame.kind === 'node') return null
    let source: string
    try {
        source = await readFile(frame.file, 'utf8')
    } catch {
        return null
    }
    const lines = source.split('\n')
    const first = Math.max(1, frame.line - 4)
    const last = Math.min(lines.length, frame.line + 4)
    const rows = []
    for (let number = first; number <= last; number++) {
        rows.push(
            html`<span class="${number === frame.line ? 'line current' : 'line'}"><span class="number">${number}</span>${lines[number - 1]}</span>\n`,
        )
    }
    return html`<pre class="source">${rows}</pre>`
}

const hiddenHeaders: readonly string[] = ['cookie', 'authorization', 'proxy-authorization', 'x-csrf-token', 'x-xsrf-token', 'x-api-key']

function redacted(name: string, redact: readonly string[]): boolean {
    const lower = name.toLowerCase()
    return hiddenHeaders.includes(lower) || redact.some((word) => lower.includes(word.toLowerCase()))
}

export interface DebugPageOptions {
    readonly basePath: string
    /** Words whose headers and values are hidden (the log's redact list). */
    readonly redact: readonly string[]
    readonly context: Readonly<Record<string, unknown>>
}

/** The development error page for `error`. */
export async function debugPage(error: unknown, request: HttpRequest<unknown>, status: number, options: DebugPageOptions): Promise<Html> {
    const chain: unknown[] = []
    for (
        let current: unknown = error;
        current !== undefined && current !== null && chain.length < 5;
        current = (current as { cause?: unknown }).cause
    ) {
        chain.push(current)
    }
    const sections: Html[] = []
    for (const [index, item] of chain.entries()) {
        const name = item instanceof Error ? item.name : typeof item
        const message = item instanceof Error ? item.message : String(item)
        const code = (item as { code?: unknown } | null)?.code
        const frames = item instanceof Error ? framesOf(item.stack ?? '', options.basePath) : []
        const firstApplication = frames.findIndex((frame) => frame.kind === 'application')
        const open = firstApplication === -1 ? 0 : firstApplication
        const rendered: Html[] = []
        for (const [position, frame] of frames.entries()) {
            const shown = position === open || (position < 3 && frame.kind !== 'node') ? await excerpt(frame) : null
            const where = frame.file.startsWith(options.basePath) ? frame.file.slice(options.basePath.length + 1) : frame.file
            rendered.push(
                html`<li class="${`frame ${frame.kind}`}"><div class="location"><span class="function">${frame.name}</span> <span class="file">${where}:${frame.line}:${frame.column}</span></div>${shown}</li>\n`,
            )
        }
        sections.push(html`<section class="error">
<p class="kind">${index === 0 ? '' : 'Caused by '}${name}${typeof code === 'string' ? html` <code>${code}</code>` : null}</p>
<h1>${message}</h1>
<ol class="frames">${rendered}</ol>
</section>
`)
    }
    const headers = [...request.headers].map(
        ([name, value]) => html`<tr><th>${name}</th><td>${redacted(name, options.redact) ? '[redacted]' : value}</td></tr>\n`,
    )
    const context = Object.entries(options.context).map(
        ([name, value]) =>
            html`<tr><th>${name}</th><td>${redacted(name, options.redact) ? '[redacted]' : JSON.stringify(value)}</td></tr>\n`,
    )
    return html`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${status} ${error instanceof Error ? error.message : 'Server Error'}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;color:#1f2328;background:#f6f8fa}
main{max-width:72rem;margin:0 auto;padding:2rem 1rem}
.notice{background:#fff8c5;border:1px solid #d4a72c;border-radius:6px;padding:.5rem 1rem;font-size:.85rem}
section,table{background:#fff;border:1px solid #d1d9e0;border-radius:6px;margin:1rem 0}
section{padding:1rem 1.5rem}h1{font-size:1.4rem;margin:.25rem 0 1rem}h2{font-size:1rem;margin:2rem 0 .5rem}
.kind{color:#cf222e;margin:0;font-weight:600}code{font-size:.85rem;background:#eff2f5;padding:.1rem .3rem;border-radius:4px}
.frames{list-style:none;padding:0;margin:0}.frame{border-top:1px solid #eff2f5;padding:.4rem 0}.frame.node,.frame.framework{color:#59636e}
.frame.application .function{font-weight:600}.file{font-family:ui-monospace,monospace;font-size:.8rem}
.source{background:#f6f8fa;border-radius:6px;padding:.5rem 0;overflow:auto;font-size:.8rem}.line{display:block;padding:0 1rem}
.line.current{background:#ffebe9}.number{display:inline-block;width:3rem;color:#8c959f;user-select:none}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.35rem 1rem;border-top:1px solid #eff2f5;font-size:.85rem}
th{width:14rem;font-weight:600}td{font-family:ui-monospace,monospace;word-break:break-all}
</style></head>
<body><main>
<p class="notice">This page shows because APP_DEBUG is true. Never turn it on in production.</p>
${sections}
<h2>Request</h2>
<table><tr><th>method</th><td>${request.method}</td></tr><tr><th>url</th><td>${request.url.href}</td></tr><tr><th>route</th><td>${request.route?.path ?? '(none)'}</td></tr><tr><th>ip</th><td>${request.ip}</td></tr><tr><th>request id</th><td>${request.id}</td></tr></table>
<h2>Headers</h2>
<table>${headers}</table>
${context.length > 0 ? html`<h2>Context</h2>\n<table>${context}</table>` : null}
</main></body>
</html>
`
}
