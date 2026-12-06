// The transports: each built-in one passes the conformance suite (smtp against a local SMTP server through nodemailer,
// ses and resend against the HTTP client fake, read back with an independent MIME parser where they send MIME), and
// each one's own rules: SMTP authentication and settings, the SES request and its signature, the Resend request, and
// the order failover tries its mailers in.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { Application } from 'mimarjs'
import { signAwsRequest } from '../../src/aws/index.ts'
import { http, type RecordedRequest } from 'mimarjs/http-client'
import {
    ArrayTransport,
    type BuiltMessage,
    FailoverTransport,
    type MailTransport,
    ResendTransport,
    SesTransport,
    SmtpTransport,
} from 'mimarjs/mail'
import { createTestApp, type TestApplication } from 'mimarjs/testing'
import { conformanceMessage, type DeliveredMail, testMailTransport } from 'mimarjs/testing/conformance'
import { readMime } from '../fixtures/mime.ts'
import { SmtpSink } from '../fixtures/smtp.ts'

const basePath = join(import.meta.dirname, '..', 'fixtures', 'mail-app')
const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' }

async function testApp(): Promise<TestApplication> {
    return createTestApp(Application.configure({ basePath }).create(), { env: { LOG_CHANNEL: 'null' } })
}

/** An application whose HTTP client answers with `answer` and records the requests, for transports that use it. */
async function faked(answer: (request: RecordedRequest) => ReturnType<typeof http.response>) {
    const app = await testApp()
    const outgoing = app.app.scope(() => http.fake({ '*': answer }))
    return {
        app,
        outgoing,
        run: <T>(work: () => Promise<T>) => app.app.scope(work),
        close: () => app.app.close(),
    }
}

function smtpTransport(port: number, extra: Record<string, unknown> = {}): SmtpTransport {
    return SmtpTransport.fromConfig('smtp', { transport: 'smtp', host: '127.0.0.1', port, timeout: '5 seconds', ...extra }, basePath)
}

function fromArray(message: BuiltMessage): DeliveredMail {
    const names: Record<string, string> = {}
    for (const each of [message.from, ...message.to, ...message.cc]) if (each.name !== null) names[each.address] = each.name
    return {
        from: message.from.address,
        to: message.to.map((each) => each.address),
        cc: message.cc.map((each) => each.address),
        bcc: message.bcc.map((each) => each.address),
        names,
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: message.attachments,
    }
}

/** Resend's request read back: "Name <address>" strings, base64 files. */
function fromResend(body: Record<string, unknown>): DeliveredMail {
    const names: Record<string, string> = {}
    const parse = (value: unknown) =>
        ((value as string[] | undefined) ?? []).map((entry) => {
            const match = /^(?:"?(.*?)"? )?<(.+)>$/.exec(entry)
            if (match === null) return entry
            if (match[1] !== undefined) names[match[2]!] = match[1].replace(/\\(.)/g, '$1')
            return match[2]!
        })
    const [from = ''] = parse([body.from])
    const files = (body.attachments as { filename: string; content: string; content_type: string; content_id?: string }[] | undefined) ?? []
    return {
        from,
        to: parse(body.to),
        cc: parse(body.cc),
        bcc: parse(body.bcc),
        names,
        subject: body.subject as string,
        text: body.text as string,
        html: (body.html as string | undefined) ?? '',
        attachments: files.map((file) => ({
            filename: file.filename,
            contentType: file.content_type,
            content: new Uint8Array(Buffer.from(file.content, 'base64')),
            contentId: file.content_id ?? null,
        })),
    }
}

function sesDelivered(requests: readonly RecordedRequest[]): Promise<DeliveredMail[]> {
    return Promise.all(
        requests.map(async (request) => {
            const body = request.json<{ Destination: Record<string, string[]>; Content: { Raw: { Data: string } } }>()
            const envelope = Object.values(body.Destination).flat()
            return (await readMime(Buffer.from(body.Content.Raw.Data, 'base64'), envelope)).delivered
        }),
    )
}

let sink: SmtpSink
let refusing: SmtpSink
before(async () => {
    sink = await SmtpSink.start({ users: { mailer: 's3cret' } })
    refusing = await SmtpSink.start({ refuse: '554 5.7.1 Rejected as spam' })
})
after(async () => {
    await sink.close()
    await refusing.close()
})

testMailTransport('array', () => {
    const transport = new ArrayTransport()
    return { transport, delivered: async () => transport.messages.map(fromArray) }
})

testMailTransport(
    'smtp',
    () => {
        const start = sink.received.length
        const transport = smtpTransport(sink.port, { username: 'mailer', password: 's3cret' })
        return {
            transport,
            delivered: () => Promise.all(sink.received.slice(start).map(async (each) => (await readMime(each.raw, each.to)).delivered)),
            close: () => transport.close(),
        }
    },
    {
        failing: () => {
            const transport = smtpTransport(refusing.port)
            return { transport, delivered: async () => [], close: () => transport.close() }
        },
    },
)

testMailTransport(
    'ses',
    async () => {
        const fake = await faked(() => http.response({ MessageId: 'ses-1' }))
        return {
            transport: new SesTransport({ region: 'eu-west-1', credentials }),
            delivered: () => sesDelivered(fake.outgoing.sent()),
            run: fake.run,
            close: fake.close,
        }
    },
    {
        failing: async () => {
            const fake = await faked(() => http.response({ message: 'Email address is not verified.' }, 400))
            return {
                transport: new SesTransport({ region: 'eu-west-1', credentials }),
                delivered: async () => [],
                run: fake.run,
                close: fake.close,
            }
        },
    },
)

testMailTransport(
    'resend',
    async () => {
        const fake = await faked(() => http.response({ id: 're_1' }))
        return {
            transport: new ResendTransport({ key: 're_test' }),
            delivered: async () => fake.outgoing.sent().map((request) => fromResend(request.json())),
            run: fake.run,
            close: fake.close,
        }
    },
    {
        failing: async () => {
            const fake = await faked(() => http.response({ name: 'validation_error', message: 'Invalid `to` field.' }, 422))
            return { transport: new ResendTransport({ key: 're_test' }), delivered: async () => [], run: fake.run, close: fake.close }
        },
    },
)

testMailTransport('failover', () => {
    const backup = new ArrayTransport()
    const broken: MailTransport = { send: () => Promise.reject(new Error('connection refused')) }
    const transport = new FailoverTransport([
        { name: 'broken', transport: () => broken },
        { name: 'backup', transport: () => backup },
    ])
    return { transport, delivered: async () => backup.messages.map(fromArray) }
})

describe('the smtp transport', () => {
    test('signs in, sends the envelope with every recipient, Bcc included, and keeps one pooled connection', async () => {
        const start = sink.received.length
        const transport = smtpTransport(sink.port, { username: 'mailer', password: 's3cret', localDomain: 'app.example.com' })
        const message = conformanceMessage({ bcc: [{ address: 'audit@example.com', name: null }] })
        const result = await transport.send(message)
        await transport.send(conformanceMessage())
        await transport.close()
        assert.equal(result.id, message.id)
        const [first] = sink.received.slice(start)
        assert.equal(first!.user, 'mailer')
        assert.equal(first!.ehlo, 'app.example.com')
        assert.equal(first!.from, 'shop@example.com')
        assert.deepEqual(first!.to, ['ada@example.com', 'audit@example.com'])
        assert.ok(!/audit@example\.com/.test(first!.raw.slice(0, first!.raw.indexOf('\r\n\r\n'))), 'Bcc is not in the headers')
        assert.equal(sink.received.length - start, 2)
    })

    test('wrong credentials and a refused message reject with the server reply', async () => {
        const wrong = smtpTransport(sink.port, { username: 'mailer', password: 'nope' })
        await assert.rejects(wrong.send(conformanceMessage()), /535/)
        await wrong.close()
        const refused = smtpTransport(refusing.port)
        await assert.rejects(refused.send(conformanceMessage()), /554 5\.7\.1 Rejected as spam/)
        await refused.close()
    })

    test('MAIL_URL gives the host, port and credentials, and the scheme says how TLS starts', async () => {
        const start = sink.received.length
        const transport = SmtpTransport.fromConfig(
            'smtp',
            { transport: 'smtp', url: `smtp://mailer:s3cret@127.0.0.1:${sink.port}`, host: 'ignored.example', port: 1 },
            basePath,
        )
        await transport.send(conformanceMessage())
        await transport.close()
        assert.equal(sink.received[start]?.user, 'mailer')
        assert.throws(() => SmtpTransport.fromConfig('smtp', { transport: 'smtp', scheme: 'smtps+starttls' }, basePath), {
            code: 'E_MAIL_CONFIG',
            message: 'The smtp mailer\'s scheme is "smtps+starttls". Use smtp (STARTTLS when offered) or smtps (TLS from the start).',
        })
        assert.throws(() => SmtpTransport.fromConfig('smtp', { transport: 'smtp', url: 'not a url' }, basePath), { code: 'E_MAIL_CONFIG' })
        assert.equal(SmtpTransport.problem('smtp', { transport: 'smtp' }, basePath), null, 'nodemailer is installed beside the framework')
    })
})

describe('the ses transport', () => {
    test('sends the raw message to SES v2, signed with SigV4, with Bcc in the destination, the configuration set and tags', async () => {
        const fake = await faked(() => http.response({ MessageId: '0100-ses' }))
        try {
            const transport = new SesTransport({
                region: 'eu-west-1',
                credentials: { ...credentials, sessionToken: 'token' },
                configurationSet: 'tracking',
            })
            const message = conformanceMessage({
                bcc: [{ address: 'audit@example.com', name: null }],
                tags: ['welcome'],
                metadata: { campaign: 'winter' },
            })
            const result = await fake.run(() => transport.send(message))
            assert.equal(result.id, '0100-ses')
            const [request] = fake.outgoing.sent()
            assert.equal(request!.method, 'POST')
            assert.equal(request!.url, 'https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails')
            const body = request!.json<Record<string, unknown>>()
            assert.deepEqual(body.Destination, { ToAddresses: ['ada@example.com'], CcAddresses: [], BccAddresses: ['audit@example.com'] })
            assert.equal(body.ConfigurationSetName, 'tracking')
            assert.deepEqual(body.EmailTags, [
                { Name: 'welcome', Value: 'true' },
                { Name: 'campaign', Value: 'winter' },
            ])
            assert.equal(request!.headers.get('x-amz-security-token'), 'token')
            const at = Temporal.PlainDateTime.from(
                request!.headers.get('x-amz-date')!.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6'),
            )
                .toZonedDateTime('UTC')
                .toInstant()
            const expected = signAwsRequest(
                {
                    method: 'POST',
                    url: request!.url,
                    headers: { 'content-type': request!.headers.get('content-type')! },
                    body: request!.text(),
                },
                { region: 'eu-west-1', service: 'ses', credentials: { ...credentials, sessionToken: 'token' }, at },
            )
            assert.equal(request!.headers.get('authorization'), expected.headers.authorization, 'the signature covers what was sent')
        } finally {
            await fake.close()
        }
    })

    test("SES's refusal names its type and message", async () => {
        const fake = await faked(() =>
            http.response({ message: 'Email address is not verified.' }, 400, {
                'x-amzn-ErrorType': 'MessageRejected:http://internal.amazon.com/',
            }),
        )
        try {
            await assert.rejects(
                fake.run(() => new SesTransport({ region: 'us-east-1', credentials }).send(conformanceMessage())),
                {
                    message: 'SES answered 400 MessageRejected: Email address is not verified.',
                },
            )
        } finally {
            await fake.close()
        }
    })

    test('settings without a region or credentials are named at startup', () => {
        assert.equal(
            SesTransport.problem('ses', { transport: 'ses', region: 'us-east-1', key: null, secret: null }),
            'The ses mailer sends with Amazon SES but has no credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or key and secret in its settings.',
        )
        assert.equal(SesTransport.problem('ses', { transport: 'ses', region: 'us-east-1', key: 'a', secret: 'b' }), null)
    })
})

describe('the resend transport', () => {
    test("posts the message's fields with the API key, files in base64, tags and metadata as Resend tags", async () => {
        const fake = await faked(() => http.response({ id: 're_123' }))
        try {
            const message = conformanceMessage({
                replyTo: [{ address: 'help@example.com', name: 'Help, Desk' }],
                headers: { 'X-Campaign': 'winter' },
                tags: ['welcome'],
                metadata: { user_id: '7' },
            })
            const result = await fake.run(() => new ResendTransport({ key: 're_test' }).send(message))
            assert.equal(result.id, 're_123')
            const [request] = fake.outgoing.sent()
            assert.equal(request!.url, 'https://api.resend.com/emails')
            assert.equal(request!.headers.get('authorization'), 'Bearer re_test')
            const body = request!.json<Record<string, unknown>>()
            assert.equal(body.from, 'The Shop <shop@example.com>')
            assert.deepEqual(body.reply_to, ['"Help, Desk" <help@example.com>'])
            assert.deepEqual(body.headers, { 'X-Campaign': 'winter' })
            assert.deepEqual(body.tags, [
                { name: 'welcome', value: 'true' },
                { name: 'user_id', value: '7' },
            ])
        } finally {
            await fake.close()
        }
    })

    test("Resend's refusal names its error, and a missing key is named at startup", async () => {
        const fake = await faked(() => http.response({ statusCode: 422, name: 'validation_error', message: 'Invalid `to` field.' }, 422))
        try {
            await assert.rejects(
                fake.run(() => new ResendTransport({ key: 're_test' }).send(conformanceMessage())),
                {
                    message: 'Resend answered 422 validation_error: Invalid `to` field.',
                },
            )
        } finally {
            await fake.close()
        }
        assert.equal(
            ResendTransport.problem('resend', { transport: 'resend', key: null }),
            'The resend mailer sends with Resend but has no API key. Set RESEND_API_KEY, or key in its settings.',
        )
    })
})

describe('the failover transport', () => {
    const recording = (name: string, log: string[], fails: boolean): MailTransport => ({
        async send() {
            log.push(name)
            if (fails) throw new Error(`${name} is down`)
            return { id: name }
        },
    })

    test('tries its mailers in order and stops at the first that accepts', async () => {
        const log: string[] = []
        const transport = new FailoverTransport([
            { name: 'ses', transport: () => recording('ses', log, true) },
            { name: 'smtp', transport: () => recording('smtp', log, false) },
            { name: 'log', transport: () => recording('log', log, false) },
        ])
        assert.deepEqual(await transport.send(conformanceMessage()), { id: 'smtp' })
        assert.deepEqual(log, ['ses', 'smtp'])
    })

    test('a mailer that cannot be built counts as failed, and when all fail the error names each', async () => {
        const log: string[] = []
        const transport = new FailoverTransport([
            {
                name: 'resend',
                transport: () => {
                    throw new Error('no API key')
                },
            },
            { name: 'smtp', transport: () => recording('smtp', log, true) },
        ])
        await assert.rejects(transport.send(conformanceMessage()), {
            message: 'every mailer failed. resend: no API key; smtp: smtp is down',
        })
    })
})
