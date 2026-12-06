// The resend transport: one POST to Resend's API with the message's fields, through the HTTP client (so `http.fake()`
// answers it in tests). Only RESEND_API_KEY is needed. Tags and metadata become Resend tags.
import type { MailerConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { http } from '../http-client/index.ts'
import type { Frozen } from '../support/index.ts'
import type { MailAddress } from './address.ts'
import type { BuiltMessage, MailTransport } from './transport.ts'

export interface ResendOptions {
    readonly key: string
    /** Default `https://api.resend.com`. */
    readonly endpoint?: string
}

/** `"Ada Lovelace" <ada@example.com>`: a name with characters an address list gives meaning to is quoted. */
export function addressText(address: MailAddress): string {
    if (address.name === null) return address.address
    const name = /[",:;<>@()[\]\\]/.test(address.name) ? `"${address.name.replace(/[\\"]/g, '\\$&')}"` : address.name
    return `${name} <${address.address}>`
}

/** Tags and metadata as name and value pairs: a tag is `{ name: tag, value: 'true' }`. */
export function tagPairs(message: BuiltMessage): { name: string; value: string }[] {
    return [
        ...message.tags.map((tag) => ({ name: tag, value: 'true' })),
        ...Object.entries(message.metadata).map(([name, value]) => ({ name, value })),
    ]
}

export class ResendTransport implements MailTransport {
    readonly #options: ResendOptions

    constructor(options: ResendOptions) {
        this.#options = options
    }

    /** What is wrong with a resend mailer's settings, or null. */
    static problem(name: string, options: Frozen<MailerConfig>): string | null {
        return typeof options.key === 'string' && options.key !== ''
            ? null
            : `The ${name} mailer sends with Resend but has no API key. Set RESEND_API_KEY, or key in its settings.`
    }

    static fromConfig(name: string, options: Frozen<MailerConfig>): ResendTransport {
        const problem = ResendTransport.problem(name, options)
        if (problem !== null) throw new MimarError('E_MAIL_CONFIG', problem)
        return new ResendTransport({
            key: options.key as string,
            ...(typeof options.endpoint === 'string' ? { endpoint: options.endpoint } : {}),
        })
    }

    async send(message: BuiltMessage): Promise<{ id?: string }> {
        const base64 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
        const body = {
            from: addressText(message.from),
            to: message.to.map(addressText),
            ...(message.cc.length > 0 ? { cc: message.cc.map(addressText) } : {}),
            ...(message.bcc.length > 0 ? { bcc: message.bcc.map(addressText) } : {}),
            ...(message.replyTo.length > 0 ? { reply_to: message.replyTo.map(addressText) } : {}),
            subject: message.subject,
            ...(message.html === '' ? {} : { html: message.html }),
            text: message.text,
            ...(Object.keys(message.headers).length > 0 ? { headers: message.headers } : {}),
            ...(message.attachments.length > 0
                ? {
                      attachments: message.attachments.map((file) => ({
                          filename: file.filename,
                          content: base64(file.content),
                          content_type: file.contentType,
                          ...(file.contentId === null ? {} : { content_id: file.contentId }),
                      })),
                  }
                : {}),
            ...(message.tags.length + Object.keys(message.metadata).length > 0 ? { tags: tagPairs(message) } : {}),
        }
        const endpoint = (this.#options.endpoint ?? 'https://api.resend.com').replace(/\/+$/, '')
        const response = await http.withToken(this.#options.key).acceptJson().timeout('30s').post(`${endpoint}/emails`, { json: body })
        const answer = await response.text()
        let parsed: { id?: unknown; name?: unknown; message?: unknown } = {}
        try {
            parsed = JSON.parse(answer) as typeof parsed
        } catch {}
        if (!response.ok) {
            const detail =
                typeof parsed.message === 'string'
                    ? `${typeof parsed.name === 'string' ? `${parsed.name}: ` : ''}${parsed.message}`
                    : answer.slice(0, 300)
            throw new Error(`Resend answered ${response.status}${detail === '' ? '' : ` ${detail}`}`)
        }
        return typeof parsed.id === 'string' ? { id: parsed.id } : {}
    }
}
