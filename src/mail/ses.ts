// The ses transport: Amazon SES v2 SendEmail with the composed MIME message, signed with SigV4 and sent through the
// HTTP client (so `http.fake()` answers it in tests). The envelope's recipients, Bcc included, go in Destination; the
// message itself never names Bcc recipients.
import { type AwsCredentials, signAwsRequest } from '../aws/index.ts'
import type { MailerConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import { http } from '../http-client/index.ts'
import type { Frozen } from '../support/index.ts'
import { addressSpec, composeMime } from './mime.ts'
import { tagPairs } from './resend.ts'
import type { BuiltMessage, MailTransport } from './transport.ts'

export interface SesOptions {
    readonly region: string
    readonly credentials: AwsCredentials
    /** SES_CONFIGURATION_SET: the configuration set whose rules (events, tracking) the message follows. */
    readonly configurationSet?: string | null
    /** Default `https://email.<region>.amazonaws.com`. */
    readonly endpoint?: string
}

function text(options: Frozen<MailerConfig>, key: string): string | null {
    const value = options[key]
    return typeof value === 'string' && value !== '' ? value : null
}

export class SesTransport implements MailTransport {
    readonly #options: SesOptions

    constructor(options: SesOptions) {
        this.#options = options
    }

    /** What is wrong with an ses mailer's settings, or null. */
    static problem(name: string, options: Frozen<MailerConfig>): string | null {
        if (text(options, 'region') === null)
            return `The ${name} mailer sends with Amazon SES but names no region. Set AWS_DEFAULT_REGION, or region in its settings.`
        if (text(options, 'key') === null || text(options, 'secret') === null) {
            return `The ${name} mailer sends with Amazon SES but has no credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or key and secret in its settings.`
        }
        return null
    }

    static fromConfig(name: string, options: Frozen<MailerConfig>): SesTransport {
        const problem = SesTransport.problem(name, options)
        if (problem !== null) throw new MimarError('E_MAIL_CONFIG', problem)
        const endpoint = text(options, 'endpoint')
        return new SesTransport({
            region: text(options, 'region')!,
            credentials: {
                accessKeyId: text(options, 'key')!,
                secretAccessKey: text(options, 'secret')!,
                sessionToken: text(options, 'token'),
            },
            configurationSet: text(options, 'configurationSet'),
            ...(endpoint === null ? {} : { endpoint }),
        })
    }

    async send(message: BuiltMessage): Promise<{ id?: string }> {
        const { region, credentials, configurationSet } = this.#options
        const endpoint = (this.#options.endpoint ?? `https://email.${region}.amazonaws.com`).replace(/\/+$/, '')
        const url = `${endpoint}/v2/email/outbound-emails`
        const tags = tagPairs(message)
        const raw = composeMime(message)
        const body = JSON.stringify({
            Destination: {
                ToAddresses: message.to.map((recipient) => addressSpec(recipient.address)),
                CcAddresses: message.cc.map((recipient) => addressSpec(recipient.address)),
                BccAddresses: message.bcc.map((recipient) => addressSpec(recipient.address)),
            },
            Content: { Raw: { Data: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64') } },
            ...(configurationSet === null || configurationSet === undefined ? {} : { ConfigurationSetName: configurationSet }),
            ...(tags.length > 0 ? { EmailTags: tags.map((tag) => ({ Name: tag.name, Value: tag.value })) } : {}),
        })
        // Signed by the real time: AWS refuses a signature five minutes from its own clock, whatever a test clock says.
        const signed = signAwsRequest(
            { method: 'POST', url, headers: { 'content-type': 'application/json' }, body },
            { region, service: 'ses', credentials, at: Temporal.Now.instant() },
        )
        const headers = Object.fromEntries(Object.entries(signed.headers).filter(([name]) => name.toLowerCase() !== 'content-type'))
        const response = await http.withHeaders(headers).timeout('30s').post(url, { body, contentType: 'application/json' })
        const answer = await response.text()
        let parsed: { MessageId?: unknown; message?: unknown; Message?: unknown } = {}
        try {
            parsed = JSON.parse(answer) as typeof parsed
        } catch {}
        if (!response.ok) {
            const type = response.headers.get('x-amzn-errortype')?.split(':')[0] ?? ''
            const detail =
                typeof parsed.message === 'string'
                    ? parsed.message
                    : typeof parsed.Message === 'string'
                      ? parsed.Message
                      : answer.slice(0, 300)
            throw new Error(`SES answered ${response.status}${type === '' ? '' : ` ${type}`}${detail === '' ? '' : `: ${detail}`}`)
        }
        return typeof parsed.MessageId === 'string' ? { id: parsed.MessageId } : {}
    }
}
