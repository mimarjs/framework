// The smtp transport: messages composed here, sent over SMTP by nodemailer (an optional package, installed by the
// application). nodemailer receives the finished MIME message and the envelope, so what is sent is exactly what the
// composer wrote, and Bcc recipients are in the envelope only. Connections are pooled and close with the application.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { MailerConfig } from '../config/index.ts'
import { MimarError } from '../errors/index.ts'
import type { DurationInput, Frozen } from '../support/index.ts'
import { milliseconds } from '../time/index.ts'
import { addressSpec, composeMime } from './mime.ts'
import type { BuiltMessage, MailTransport } from './transport.ts'

/** The part of nodemailer the transport uses. */
interface Nodemailer {
    createTransport(options: Record<string, unknown>): {
        sendMail(mail: { envelope: { from: string; to: string[] }; raw: Buffer }): Promise<{ messageId?: string }>
        close(): void
    }
}

export interface SmtpOptions {
    readonly host: string
    readonly port: number
    /** TLS from the start (smtps, usually port 465). Otherwise STARTTLS is used when the server offers it. */
    readonly secure: boolean
    readonly username: string | null
    readonly password: string | null
    /** The name the client gives in EHLO. Default: the machine's name. */
    readonly localDomain: string | null
    /** How long connecting, the greeting and each reply may take, in milliseconds. */
    readonly timeout: number
    /** Where nodemailer is found: the application's folder. */
    readonly basePath: string
}

/** Thrown when an smtp mailer cannot work: nodemailer is missing, or its settings are wrong. */
export class SmtpSetupError extends MimarError {
    constructor(message: string) {
        super('E_MAIL_CONFIG', message)
    }
}

function text(options: Frozen<MailerConfig>, key: string): string | null {
    const value = options[key]
    return typeof value === 'string' && value !== '' ? value : null
}

/** Loads nodemailer from the application, else from beside the framework; null when neither has it. */
function loadNodemailer(basePath: string): Nodemailer | null {
    for (const from of [join(basePath, 'package.json'), import.meta.url]) {
        try {
            return createRequire(from)('nodemailer') as Nodemailer
        } catch (error) {
            if ((error as { code?: string }).code !== 'MODULE_NOT_FOUND') throw error
        }
    }
    return null
}

export class SmtpTransport implements MailTransport {
    readonly #options: SmtpOptions
    readonly #name: string
    #transporter: ReturnType<Nodemailer['createTransport']> | null = null

    constructor(name: string, options: SmtpOptions) {
        this.#name = name
        this.#options = options
    }

    /** What is wrong with an smtp mailer's settings, or null: for the startup checks. */
    static problem(name: string, options: Frozen<MailerConfig>, basePath: string): string | null {
        if (loadNodemailer(basePath) === null) {
            return `The ${name} mailer sends over SMTP with nodemailer, which is not installed. Install it: npm install nodemailer`
        }
        try {
            SmtpTransport.fromConfig(name, options, basePath)
            return null
        } catch (error) {
            return (error as Error).message
        }
    }

    /** The options of an smtp mailer: MAIL_URL, or MAIL_HOST, MAIL_PORT, MAIL_SCHEME and the rest. */
    static fromConfig(name: string, options: Frozen<MailerConfig>, basePath: string): SmtpTransport {
        const url = text(options, 'url')
        let scheme = text(options, 'scheme')
        let host = text(options, 'host') ?? '127.0.0.1'
        let port = typeof options.port === 'number' ? options.port : null
        let username = text(options, 'username')
        let password = text(options, 'password')
        if (url !== null) {
            if (!URL.canParse(url))
                throw new SmtpSetupError(`The ${name} mailer's url (MAIL_URL) is not a URL such as smtp://user:pass@smtp.example.com:587.`)
            const parsed = new URL(url)
            scheme = parsed.protocol.replace(/:$/, '')
            host = parsed.hostname
            if (parsed.port !== '') port = Number(parsed.port)
            if (parsed.username !== '') username = decodeURIComponent(parsed.username)
            if (parsed.password !== '') password = decodeURIComponent(parsed.password)
        }
        if (scheme !== null && scheme !== 'smtp' && scheme !== 'smtps') {
            throw new SmtpSetupError(
                `The ${name} mailer's scheme is "${scheme}". Use smtp (STARTTLS when offered) or smtps (TLS from the start).`,
            )
        }
        const secure = scheme === 'smtps' || (scheme === null && port === 465)
        const timeout = options.timeout
        return new SmtpTransport(name, {
            host,
            port: port ?? (secure ? 465 : 587),
            secure,
            username,
            password,
            localDomain: text(options, 'localDomain'),
            timeout: timeout instanceof Temporal.Duration || typeof timeout === 'string' ? milliseconds(timeout as DurationInput) : 30_000,
            basePath,
        })
    }

    #connect(): ReturnType<Nodemailer['createTransport']> {
        if (this.#transporter !== null) return this.#transporter
        const nodemailer = loadNodemailer(this.#options.basePath)
        if (nodemailer === null) {
            throw new SmtpSetupError(
                `The ${this.#name} mailer sends over SMTP with nodemailer, which is not installed. Install it: npm install nodemailer`,
            )
        }
        const { host, port, secure, username, password, localDomain, timeout } = this.#options
        this.#transporter = nodemailer.createTransport({
            host,
            port,
            secure,
            pool: true,
            ...(username === null ? {} : { auth: { user: username, pass: password ?? '' } }),
            ...(localDomain === null ? {} : { name: localDomain }),
            connectionTimeout: timeout,
            greetingTimeout: timeout,
            socketTimeout: timeout,
        })
        return this.#transporter
    }

    async send(message: BuiltMessage): Promise<{ id?: string }> {
        const transporter = this.#connect()
        await transporter.sendMail({
            envelope: {
                from: addressSpec(message.from.address),
                to: [...message.to, ...message.cc, ...message.bcc].map((recipient) => addressSpec(recipient.address)),
            },
            raw: Buffer.from(composeMime(message)),
        })
        return { id: message.id }
    }

    async close(): Promise<void> {
        this.#transporter?.close()
        this.#transporter = null
    }
}
