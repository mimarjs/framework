// The MIME composer: every shape a message can take, read back by postal-mime (a parser written apart from it); the
// exact bytes of two small messages; the line rules of RFC 5322 and 2045; and hostile input in every field a mailable
// or its data can reach, none of which may add a header, a recipient or a part.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { type BuiltMessage, composeMime, type MailAttachment } from 'mimarjs/mail'
import { conformanceMessage } from 'mimarjs/testing/conformance'
import { readMime } from '../fixtures/mime.ts'

const at = Temporal.Instant.from('2026-12-06T14:30:05Z')
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

function message(overrides: Partial<BuiltMessage> = {}): BuiltMessage {
    return conformanceMessage({ id: 'fixed-id@example.com', date: at, ...overrides })
}

function file(filename: string, content: string | Uint8Array, contentType = 'text/plain', contentId: string | null = null): MailAttachment {
    return { filename, contentType, content: typeof content === 'string' ? new TextEncoder().encode(content) : content, contentId }
}

/** The content types of the message's parts, nested as written. */
function structure(raw: string): string[] {
    return [...raw.matchAll(/^Content-Type: ([^;\r\n]+)/gm)].map((match) => match[1]!)
}

describe('the MIME composer', () => {
    test('a text-only message is one text/plain part, byte for byte', () => {
        const raw = text(composeMime(message({ html: '', text: 'Hello Ada,\nyour order has shipped.' })))
        assert.equal(
            raw,
            [
                'From: The Shop <shop@example.com>',
                'To: Ada Lovelace <ada@example.com>',
                'Subject: Your order has shipped',
                'Date: Sun, 06 Dec 2026 14:30:05 +0000',
                'Message-ID: <fixed-id@example.com>',
                'MIME-Version: 1.0',
                'Content-Type: text/plain; charset=utf-8',
                'Content-Transfer-Encoding: quoted-printable',
                '',
                'Hello Ada,',
                'your order has shipped.',
                '',
            ].join('\r\n'),
        )
    })

    test('a message with HTML is multipart/alternative, text first, byte for byte', () => {
        const raw = text(composeMime(message({ html: '<p>Hi</p>', text: 'Hi' })))
        const boundary = /boundary="([^"]+)"/.exec(raw)![1]!
        assert.match(boundary, /^mimar-[0-9a-f]{32}$/)
        assert.equal(
            raw.slice(raw.indexOf('Content-Type: multipart')),
            [
                'Content-Type: multipart/alternative;',
                ` boundary="${boundary}"`,
                '',
                `--${boundary}`,
                'Content-Type: text/plain; charset=utf-8',
                'Content-Transfer-Encoding: quoted-printable',
                '',
                'Hi',
                `--${boundary}`,
                'Content-Type: text/html; charset=utf-8',
                'Content-Transfer-Encoding: quoted-printable',
                '',
                '<p>Hi</p>',
                `--${boundary}--`,
                '',
            ].join('\r\n'),
        )
        assert.equal(text(composeMime(message({ html: '<p>Hi</p>', text: 'Hi' }))), raw, 'the same message composes the same bytes')
    })

    test('inline images sit in multipart/related with the HTML, attachments in multipart/mixed around it all', async () => {
        const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255])
        const built = message({
            html: '<img src="cid:logo@mimar" alt="">',
            attachments: [
                file('invoice.pdf', new Uint8Array([0, 1, 2, 3]), 'application/pdf'),
                file('logo.png', logo, 'image/png', 'logo@mimar'),
            ],
        })
        const raw = text(composeMime(built))
        assert.deepEqual(structure(raw), [
            'multipart/mixed',
            'multipart/alternative',
            'text/plain',
            'multipart/related',
            'text/html',
            'image/png',
            'application/pdf',
        ])
        const { email, delivered } = await readMime(raw, ['ada@example.com'])
        assert.equal(email.attachments.length, 2)
        const image = delivered.attachments.find((each) => each.filename === 'logo.png')!
        assert.equal(image.contentId, 'logo@mimar')
        assert.deepEqual([...image.content], [...logo])
        assert.match(raw, /Content-Disposition: inline; filename="logo\.png"\r\nContent-ID: <logo@mimar>/)
        assert.match(raw, /Content-Disposition: attachment; filename="invoice\.pdf"/)
    })

    test('a text-only message with files is multipart/mixed', async () => {
        const raw = text(composeMime(message({ html: '', attachments: [file('notes.txt', 'notes')] })))
        assert.deepEqual(structure(raw), ['multipart/mixed', 'text/plain', 'text/plain'])
        const { delivered } = await readMime(raw, [])
        assert.equal(delivered.html, '')
        assert.equal(delivered.attachments[0]!.filename, 'notes.txt')
    })

    test('headers beyond ASCII are encoded words; long ones fold; addresses keep their domain in ASCII', async () => {
        const subject = `Grüße aus München — ${'ein sehr langer Betreff '.repeat(4)}✓`
        const built = message({
            subject,
            from: { address: 'shop@münchen.example', name: 'Café Ünal' },
            to: [{ address: 'zoe@example.com', name: 'Zoë' }],
            cc: [{ address: 'q@example.com', name: 'Quotes "and" commas, too' }],
        })
        const raw = text(composeMime(built))
        const headers = raw.slice(0, raw.indexOf('\r\n\r\n'))
        assert.match(headers, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <shop@xn--mnchen-3ya\.example>$/m)
        assert.match(headers, /^Cc: "Quotes \\"and\\" commas, too" <q@example\.com>$/m)
        assert.match(headers, /^Subject: =\?UTF-8\?B\?/m)
        for (const line of headers.split('\r\n')) {
            assert.ok(line.length <= 78, `a header line is ${line.length} long: ${line}`)
            for (const word of line.match(/=\?[^?]+\?B\?[^?]*\?=/g) ?? [])
                assert.ok(word.length <= 75, 'an encoded word is at most 75 long')
        }
        const { email, delivered } = await readMime(raw, [])
        assert.equal(email.subject, subject)
        assert.equal(delivered.names['zoe@example.com'], 'Zoë')
        assert.equal(delivered.names['q@example.com'], 'Quotes "and" commas, too')
        assert.equal(delivered.from, 'shop@xn--mnchen-3ya.example')
    })

    test('quoted-printable lines stay within 76, and dots, "From " and trailing spaces survive the way', async () => {
        const body = [
            `${'x'.repeat(200)}=${'é'.repeat(50)}`,
            '.',
            '.leading dot',
            'From the start',
            'trailing space ',
            'tab\tinside',
            '',
        ].join('\n')
        const raw = text(composeMime(message({ html: '', text: body })))
        const encoded = raw.slice(raw.indexOf('\r\n\r\n') + 4)
        for (const line of encoded.split('\r\n')) {
            assert.ok(line.length <= 76, `a body line is ${line.length} long`)
            assert.ok(!line.startsWith('.'), 'no line starts with a dot')
            assert.ok(!line.startsWith('From '), 'no line starts with "From "')
            assert.ok(!/[ \t]$/.test(line), 'no line ends in white space')
        }
        assert.ok(!/\r(?!\n)|(?<!\r)\n/.test(raw), 'every line ends in CRLF')
        const { delivered } = await readMime(raw, [])
        assert.equal(delivered.text.replace(/\n+$/, ''), body.replace(/\n+$/, ''))
    })

    test('file names beyond ASCII and long ones are RFC 2231 parameters, and base64 lines are 76 long', async () => {
        const name = `${'Rechnung für März '.repeat(5)}— 注文.pdf`
        const big = new Uint8Array(10_000).map((_, index) => index % 251)
        const raw = text(composeMime(message({ attachments: [file(name, big, 'application/pdf'), file('a/../../etc/passwd', 'x')] })))
        assert.match(raw, /filename\*0\*=UTF-8''Rechnung%20f%C3%BCr/)
        const { delivered } = await readMime(raw, [])
        assert.equal(delivered.attachments[0]!.filename, name)
        assert.deepEqual([...delivered.attachments[0]!.content], [...big])
        assert.equal(delivered.attachments[1]!.filename, 'passwd', 'folders are dropped from a file name')
        const base64 = raw.split('\r\n').filter((line) => /^[A-Za-z0-9+/=]{60,}$/.test(line))
        assert.ok(base64.length > 10 && base64.slice(0, -1).every((line) => line.length === 76))
    })

    test('Bcc never appears, and a message to Bcc alone names undisclosed recipients', () => {
        const raw = text(composeMime(message({ to: [], bcc: [{ address: 'secret@example.com', name: 'Secret' }] })))
        assert.ok(!/secret/i.test(raw))
        assert.match(raw, /^To: undisclosed-recipients:;$/m)
    })
})

describe('hostile input', () => {
    const evil = 'x\r\nBcc: victim@evil.example\r\nX-Injected: yes\r\n\r\n<script>alert(1)</script>'

    async function parse(built: BuiltMessage) {
        const raw = text(composeMime(built))
        const { email } = await readMime(raw, [])
        return { raw, email, headers: email.headers.map((header) => header.key) }
    }

    test('a subject, a name or a header value with line breaks adds no header and no recipient', async () => {
        const { raw, email, headers } = await parse(
            message({
                subject: evil,
                from: { address: 'shop@example.com', name: evil },
                to: [{ address: 'ada@example.com', name: evil }],
                headers: { 'X-Campaign': evil },
            }),
        )
        assert.ok(!headers.includes('bcc') && !headers.includes('x-injected'), `headers: ${headers.join(', ')}`)
        assert.equal(email.bcc, undefined)
        assert.deepEqual(
            email.to?.map((item) => item.address),
            ['ada@example.com'],
        )
        assert.equal(email.subject, evil.replace(/[\r\n]+/g, ' '), 'the subject arrives encoded, its line breaks read as spaces')
        assert.ok(!raw.includes('\r\nBcc:') && !raw.includes('\r\nX-Injected:'))
        assert.equal(email.headers.find((header) => header.key === 'x-campaign')?.value.includes('\n'), false)
    })

    test('a file name with quotes and line breaks stays one parameter', async () => {
        const { raw, email } = await parse(message({ attachments: [file(`evil"\r\nContent-Type: text/html\r\n\r\n<b>.pdf`, 'x')] }))
        assert.equal(email.attachments.length, 1)
        assert.equal(email.attachments[0]!.mimeType, 'text/plain')
        assert.ok(!raw.includes('\r\nContent-Type: text/html\r\n'))
    })

    test('control characters are removed from a file name, which then stays a plain quoted parameter', async () => {
        const { raw, email } = await parse(message({ attachments: [file('\u0000inv\u0007oi\u001bce\u007f.pdf\t', 'x')] }))
        assert.equal(email.attachments[0]!.filename, 'invoice.pdf')
        assert.ok(raw.includes('; name="invoice.pdf"') && raw.includes('; filename="invoice.pdf"'))
    })

    test('text that imitates a boundary cannot end a part, even when the message id (and so the boundary) is known', async () => {
        const first = text(composeMime(message()))
        const boundary = /boundary="([^"]+)"/.exec(first)![1]!
        const forged = `--${boundary}\nContent-Type: text/html\n\n<b>injected</b>\n--${boundary}--`
        const { raw, email } = await parse(message({ text: forged }))
        assert.equal(email.attachments.length, 0)
        assert.equal(email.html, '<p>Your order is on its way.</p>')
        assert.equal(email.text?.replace(/\n+$/, ''), forged, 'the text arrives as text')
        assert.ok(raw.includes(`\r\n=2D-${boundary}\r\n`), 'the forged boundary line is encoded')
    })

    test('an address, a type, a content id, a header name or a message id that could write a header is refused', () => {
        const refused = (built: BuiltMessage) => assert.throws(() => composeMime(built), { code: 'E_MAIL_HEADER' })
        refused(message({ to: [{ address: 'ada@example.com>\r\nBcc: <victim@evil.example', name: null }] }))
        refused(message({ attachments: [file('a.txt', 'x', 'text/plain\r\nX-Injected: yes')] }))
        refused(message({ attachments: [file('a.png', 'x', 'image/png', 'id>\r\nX-Injected: <x')] }))
        refused(message({ headers: { 'X-Ok\r\nBcc': 'victim@evil.example' } }))
        refused(message({ headers: { Bcc: 'victim@evil.example' } }))
        refused(message({ id: 'id@example.com>\r\nBcc: <victim@evil.example' }))
    })

    test('an address whose domain converts to punctuation, or does not convert, is refused, never written as it was', () => {
        for (const address of [
            'ada@example.com\uFF0Cevil.example', // a full-width comma converts to a comma, a second recipient
            'ada@example.com\uFF1Bevil.example', // a full-width semicolon
            'ada@x\uFF20evil.example', // a full-width @ does not convert
            'ada@example.c\u202Eom', // a right-to-left override
            'ada\u2066@example.com', // a bidirectional isolate
            'ada@example.com\u0085x', // a C1 control
        ]) {
            assert.throws(() => composeMime(message({ to: [{ address, name: null }] })), { code: 'E_MAIL_HEADER' }, JSON.stringify(address))
        }
        const raw = text(composeMime(message({ to: [{ address: 'ada@[192.0.2.1]', name: null }] })))
        assert.match(raw, /^To: ada@\[192\.0\.2\.1\]$/m, 'an address literal is a domain')
    })
})
