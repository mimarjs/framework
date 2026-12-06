// A small SMTP server for tests: it speaks enough of the protocol for nodemailer (EHLO, AUTH PLAIN and LOGIN, MAIL,
// RCPT, DATA with dot-unstuffing, RSET, NOOP, QUIT) and keeps every message it accepts.
import { createServer, type Server, type Socket } from 'node:net'

export interface ReceivedSmtp {
    readonly from: string
    readonly to: readonly string[]
    /** The message as sent, dots unstuffed, lines ending in CRLF. */
    readonly raw: string
    /** The user that signed in, or null. */
    readonly user: string | null
    readonly ehlo: string
}

export interface SmtpSinkOptions {
    /** Users and passwords: when given, MAIL needs a successful AUTH. */
    readonly users?: Readonly<Record<string, string>>
    /** Refuses every message after DATA with this reply, such as `554 5.7.1 Rejected as spam`. */
    readonly refuse?: string
}

export class SmtpSink {
    readonly received: ReceivedSmtp[] = []
    readonly #server: Server
    readonly #sockets = new Set<Socket>()
    readonly #options: SmtpSinkOptions

    private constructor(server: Server, options: SmtpSinkOptions) {
        this.#server = server
        this.#options = options
    }

    static async start(options: SmtpSinkOptions = {}): Promise<SmtpSink> {
        let sink: SmtpSink | null = null
        const server = createServer((socket) => sink!.#serve(socket))
        sink = new SmtpSink(server, options)
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        return sink
    }

    get port(): number {
        const address = this.#server.address()
        return typeof address === 'object' && address !== null ? address.port : 0
    }

    #serve(socket: Socket): void {
        this.#sockets.add(socket)
        socket.on('close', () => this.#sockets.delete(socket))
        socket.on('error', () => {})
        const reply = (line: string) => socket.write(`${line}\r\n`)
        let buffer = ''
        let state: 'command' | 'data' | 'login-user' | 'login-password' = 'command'
        let ehlo = ''
        let user: string | null = null
        let loginUser = ''
        let from = ''
        let to: string[] = []
        let lines: string[] = []
        const users = this.#options.users
        const signIn = (name: string, password: string) => {
            if (users !== undefined && users[name] === password) {
                user = name
                reply('235 2.7.0 Authentication successful')
            } else reply('535 5.7.8 Authentication credentials invalid')
        }
        const handle = (line: string) => {
            if (state === 'data') {
                if (line === '.') {
                    state = 'command'
                    if (this.#options.refuse !== undefined) reply(this.#options.refuse)
                    else {
                        this.received.push({ from, to, raw: `${lines.join('\r\n')}\r\n`, user, ehlo })
                        reply(`250 2.0.0 Ok: queued as ${this.received.length}`)
                    }
                    lines = []
                } else lines.push(line.startsWith('..') ? line.slice(1) : line)
                return
            }
            if (state === 'login-user') {
                loginUser = Buffer.from(line, 'base64').toString()
                state = 'login-password'
                return reply('334 UGFzc3dvcmQ6')
            }
            if (state === 'login-password') {
                state = 'command'
                return signIn(loginUser, Buffer.from(line, 'base64').toString())
            }
            const [verb = '', ...rest] = line.split(' ')
            const argument = rest.join(' ')
            switch (verb.toUpperCase()) {
                case 'EHLO':
                    ehlo = argument
                    return reply('250-sink.test\r\n250-AUTH PLAIN LOGIN\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 OK')
                case 'HELO':
                    ehlo = argument
                    return reply('250 sink.test')
                case 'AUTH': {
                    const [mechanism = '', initial] = argument.split(' ')
                    if (mechanism.toUpperCase() === 'PLAIN' && initial !== undefined) {
                        const [, name = '', password = ''] = Buffer.from(initial, 'base64').toString().split('\u0000')
                        return signIn(name, password)
                    }
                    if (mechanism.toUpperCase() === 'LOGIN') {
                        state = 'login-user'
                        return reply('334 VXNlcm5hbWU6')
                    }
                    return reply('504 5.5.4 Unrecognized authentication type')
                }
                case 'MAIL':
                    if (users !== undefined && user === null) return reply('530 5.7.0 Authentication required')
                    from = /<([^>]*)>/.exec(argument)?.[1] ?? ''
                    to = []
                    return reply('250 2.1.0 Ok')
                case 'RCPT':
                    to.push(/<([^>]*)>/.exec(argument)?.[1] ?? '')
                    return reply('250 2.1.5 Ok')
                case 'DATA':
                    state = 'data'
                    return reply('354 End data with <CR><LF>.<CR><LF>')
                case 'RSET':
                    from = ''
                    to = []
                    return reply('250 2.0.0 Ok')
                case 'NOOP':
                    return reply('250 2.0.0 Ok')
                case 'QUIT':
                    reply('221 2.0.0 Bye')
                    return void socket.end()
                default:
                    return reply('502 5.5.2 Command not recognized')
            }
        }
        reply('220 sink.test ESMTP')
        socket.on('data', (chunk) => {
            buffer += chunk.toString('latin1')
            let end = buffer.indexOf('\r\n')
            while (end !== -1) {
                // Bytes beyond ASCII were read as latin1, one character each; turn the line back into UTF-8 text.
                handle(Buffer.from(buffer.slice(0, end), 'latin1').toString('utf8'))
                buffer = buffer.slice(end + 2)
                end = buffer.indexOf('\r\n')
            }
        })
    }

    async close(): Promise<void> {
        for (const socket of this.#sockets) socket.destroy()
        await new Promise<void>((resolve) => this.#server.close(() => resolve()))
    }
}
