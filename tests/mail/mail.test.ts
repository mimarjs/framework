// Mailables without an application: defining, rendering both parts, the plain-text conversion, the components and
// the address checks.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
    button,
    checkAddress,
    defineMail,
    divider,
    htmlToText,
    InvalidAddressError,
    isMail,
    mail,
    mailLayout,
    panel,
    subcopy,
    table,
} from 'mimarjs/mail'
import { html } from 'mimarjs/view'

const OrderShipped = defineMail({
    subject: (data: { orderId: number; name: string }) => `Order #${data.orderId} has shipped`,
    view: (data) =>
        mailLayout(
            html`<h1>Hello ${data.name}</h1>
<p>Your order <strong>#${data.orderId}</strong> is on its way &amp; will arrive soon.</p>
${button(`https://shop.example.com/orders/${data.orderId}`, 'Track order')}`,
            { preheader: 'Your order is on the way' },
        ),
})

describe('defineMail', () => {
    test('a mailable renders its subject, the HTML part and a plain-text part derived from it', () => {
        const rendered = mail.render(OrderShipped.with({ orderId: 7, name: 'Ada <script>' }))
        assert.equal(rendered.subject, 'Order #7 has shipped')
        assert.match(rendered.html, /^<!doctype html>/)
        assert.match(rendered.html, /<h1>Hello Ada &lt;script&gt;<\/h1>/)
        assert.match(rendered.html, /<a href="https:\/\/shop\.example\.com\/orders\/7"/)
        assert.match(rendered.html, /data-mimar-preheader[^>]*>Your order is on the way<\/div>/)
        assert.equal(
            rendered.text,
            [
                'Mimar',
                '',
                'Hello Ada <script>',
                '==================',
                '',
                'Your order #7 is on its way & will arrive soon.',
                '',
                'Track order (https://shop.example.com/orders/7)',
                '',
                `© ${Temporal.Now.zonedDateTimeISO('UTC').year} Mimar. All rights reserved.`,
            ].join('\n'),
        )
    })

    test('a mailable with its own text uses it, and a subject is a string or a function', () => {
        const Reminder = defineMail({
            subject: 'A reminder',
            view: (data: { day: string }) => html`<p>See you on ${data.day}.</p>`,
            text: (data) => `See you on ${data.day}.\n\n-- The team`,
        })
        const rendered = mail.render(Reminder.with({ day: 'Monday' }))
        assert.equal(rendered.subject, 'A reminder')
        assert.equal(rendered.html, '<p>See you on Monday.</p>')
        assert.equal(rendered.text, 'See you on Monday.\n\n-- The team')
    })

    test('a mailable that takes no data is sent with .with()', () => {
        const Ping = defineMail({ subject: 'Ping', view: () => html`<p>Pong</p>` })
        assert.equal(mail.render(Ping.with()).text, 'Pong')
        assert.ok(isMail(Ping))
        assert.equal(Ping.name, null)
        assert.equal(defineMail({ name: 'ping', subject: 'Ping', view: () => html`` }).name, 'ping')
    })

    test('a subject stays on one line, whatever the data holds', () => {
        const Note = defineMail({ subject: (data: { title: string }) => `Re: ${data.title}`, view: () => html`<p>Hi</p>` })
        assert.equal(mail.render(Note.with({ title: 'Hello\r\nBcc: everyone@example.com' })).subject, 'Re: Hello Bcc: everyone@example.com')
    })

    test('defineMail refuses a definition without a view or a subject, and a blank name', () => {
        const view = () => html`<p>Hi</p>`
        assert.throws(() => defineMail(null as never), { code: 'E_INVALID_MAIL' })
        assert.throws(() => defineMail({ subject: 'Hi' } as never), { code: 'E_INVALID_MAIL', message: /needs a view/ })
        assert.throws(() => defineMail({ view } as never), { code: 'E_INVALID_MAIL', message: /needs a subject/ })
        assert.throws(() => defineMail({ name: ' ', subject: 'Hi', view }), { code: 'E_INVALID_MAIL', message: /name is the text/ })
    })

    test('a view must return html`…`, so mail is escaped like any page', () => {
        const Unsafe = defineMail({ subject: 'Hi', view: () => '<p>Hi</p>' as never })
        assert.throws(() => mail.render(Unsafe.with()), { code: 'E_INVALID_MAIL', message: /made with html`…`/ })
        assert.throws(() => mail.render({ data: {} } as never), { code: 'E_NOT_A_MAILABLE' })
    })
})

describe('the plain-text part', () => {
    test('headings are underlined, links keep their address, lists and rules stay readable', () => {
        const text = htmlToText(
            [
                '<h1>Welcome</h1>',
                '<h2>Next steps</h2>',
                '<ul><li>Confirm your email</li><li>Add a <a href="https://example.com/team">team</a></li></ul>',
                '<hr>',
                '<p>Write to <a href="mailto:help@example.com">help@example.com</a>, or go <a href="#top">back up</a>.</p>',
                '<p>Or open <a href="https://example.com">https://example.com</a>.</p>',
            ].join('\n'),
        )
        assert.equal(
            text,
            [
                'Welcome',
                '=======',
                '',
                'Next steps',
                '----------',
                '',
                '- Confirm your email',
                '- Add a team (https://example.com/team)',
                '',
                '---',
                '',
                'Write to help@example.com, or go back up.',
                '',
                'Or open https://example.com.',
            ].join('\n'),
        )
    })

    test('data tables keep their rows; the head, styles, scripts and the preheader are left out', () => {
        const markup = html`<html><head><title>Ignored</title><style>p { color: red }</style></head><body>
<div data-mimar-preheader style="display: none">Hidden preview</div>
<script>alert(1)</script>
${table([
    ['Item', 'Qty'],
    ['Book <b>', 2],
    ['Pen', 1],
])}
<p>Line one<br>Line two&nbsp;&mdash;&#33; &quot;quoted&quot; &lt;tag&gt;</p>
</body></html>`
        assert.equal(htmlToText(markup.toString()), 'Item | Qty\nBook <b> | 2\nPen | 1\n\nLine one\nLine two —! "quoted" <tag>')
    })

    test('the components render with inline styles and escape what they are given', () => {
        const body = html`${panel('Keep <this>')}${subcopy(html`If the button does not work, open <a href="https://example.com">this link</a>.`)}${divider()}${button('https://example.com/?a=1&b=2', 'Go', { color: 'error' })}`
        const markup = body.toString()
        assert.match(markup, /Keep &lt;this&gt;/)
        assert.match(markup, /href="https:\/\/example\.com\/\?a=1&amp;b=2"/)
        assert.match(markup, /background-color: #e53e3e/)
        assert.equal(
            htmlToText(markup),
            'Keep <this>\n\nIf the button does not work, open this link (https://example.com).\n\n---\n\nGo (https://example.com/?a=1&b=2)',
        )
    })
})

describe('addresses', () => {
    test('a string, { address, name } and a row with an email are all recipients', () => {
        assert.deepEqual(checkAddress('ada@example.com'), { address: 'ada@example.com', name: null })
        assert.deepEqual(checkAddress({ address: ' ada@example.com ', name: 'Ada Lovelace' }), {
            address: 'ada@example.com',
            name: 'Ada Lovelace',
        })
        assert.deepEqual(checkAddress({ id: 1, email: 'ada@example.com', name: 'Ada' }), { address: 'ada@example.com', name: 'Ada' })
    })

    test('a line break in a name cannot write a header', () => {
        assert.deepEqual(checkAddress({ address: 'ada@example.com', name: 'Ada\r\nBcc: everyone@example.com' }), {
            address: 'ada@example.com',
            name: 'Ada Bcc: everyone@example.com',
        })
    })

    test('anything else is refused with InvalidAddressError', () => {
        for (const input of ['ada', 'ada@example', 'ada@@example.com', 'Ada <ada@example.com>', 'a b@example.com', '', 42, null, {}]) {
            assert.throws(
                () => checkAddress(input),
                (error: unknown) => {
                    assert.ok(error instanceof InvalidAddressError, String(input))
                    assert.equal((error as InvalidAddressError).code, 'E_INVALID_ADDRESS')
                    return true
                },
            )
        }
        assert.throws(() => checkAddress('nope', 'The sender'), { message: 'The sender "nope" is not an email address.' })
        assert.throws(() => checkAddress({ address: 'ada@example.com', name: 3 }), { message: "A recipient's name is not text." })
    })

    test('look-alike punctuation, control characters and bidirectional formatting are refused, not converted', () => {
        for (const input of [
            'ada@example.com\uFF0Cevil.example', // a full-width comma: the domain's conversion would make it a comma
            'ada@example.com\uFF1Bevil.example', // a full-width semicolon
            'ada@x\uFF20evil.example', // a full-width @: the domain does not convert
            'ada@example.c\u202Eom', // a right-to-left override
            'ada\u202E@example.com',
            'ada@example.com\u0085x', // a C1 control (next line), which is not white space to a pattern
            '\u0085ada@example.com',
            'ada\u0000@example.com',
        ]) {
            assert.throws(() => checkAddress(input), { code: 'E_INVALID_ADDRESS' }, JSON.stringify(input))
        }
        assert.equal(checkAddress('ada@exämple.com').address, 'ada@exämple.com', 'a domain beyond ASCII is still an address')
    })
})
