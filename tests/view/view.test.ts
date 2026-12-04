import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { Html, html, safeUrl, UnsafeInterpolationError } from '../../src/view/html.ts'
import { Translator } from '../../src/view/translate.ts'

const hostile = `"><script>alert(1)</script><img src=x onerror=alert(2)>'&`

describe('html: escaping by context', () => {
    test('element text: markup characters are escaped', () => {
        assert.equal(
            html`<p>${hostile}</p>`.toString(),
            '<p>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;&#39;&amp;</p>',
        )
    })

    test('nothing, false and lists', () => {
        assert.equal(html`<p>${null}${undefined}${false}${0}${['a', '<b>']}</p>`.toString(), '<p>0a&lt;b&gt;</p>')
        assert.equal(html`<ul>${['x', 'y'].map((item) => html`<li>${item}</li>`)}</ul>`.toString(), '<ul><li>x</li><li>y</li></ul>')
    })

    test('Html values are inserted as they are; html.raw() opts out of escaping', () => {
        const inner = html`<b>${'<i>'}</b>`
        assert.equal(html`<p>${inner}</p>`.toString(), '<p><b>&lt;i&gt;</b></p>')
        assert.equal(html`<p>${html.raw('<em>trusted</em>')}</p>`.toString(), '<p><em>trusted</em></p>')
        assert.ok(inner instanceof Html)
    })

    test('quoted attributes: quotes cannot be closed', () => {
        assert.equal(
            html`<input value="${hostile}">`.toString(),
            `<input value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;&#39;&amp;">`,
        )
        assert.equal(html`<input value='${hostile}'>`.toString().includes(`'&gt;`), false)
        assert.equal(html`<div title='${"it's"}'>`.toString(), `<div title='it&#39;s'>`)
        // Html in an attribute is text: it is escaped like anything else
        assert.equal(html`<div title="${html`<b>`}">`.toString(), '<div title="&lt;b&gt;">')
    })

    test('URL attributes: only http, https, mailto, tel and relative URLs pass', () => {
        for (const url of [
            'javascript:alert(1)',
            'JaVaScRiPt:alert(1)',
            'java\tscript:alert(1)',
            ' javascript:alert(1)',
            'data:text/html,<script>',
            'vbscript:x',
        ]) {
            assert.equal(html`<a href="${url}">x</a>`.toString(), '<a href="about:invalid#unsafe">x</a>', url)
        }
        for (const url of ['https://example.com/?a=1&b=2', '/posts/1', 'mailto:a@b.c', 'tel:+33', '#top', 'relative/path']) {
            assert.equal(html`<a href="${url}">x</a>`.toString(), `<a href="${url.replace(/&/g, '&amp;')}">x</a>`)
        }
        assert.equal(html`<form action="${'javascript:x'}">`.toString(), '<form action="about:invalid#unsafe">')
        assert.equal(html`<img src="${'data:image/png;base64,AAAA'}">`.toString(), '<img src="about:invalid#unsafe">')
        // after a fixed prefix the scheme is already decided
        assert.equal(html`<a href="/search?q=${'javascript:x'}">`.toString(), '<a href="/search?q=javascript:x">')
        assert.equal(safeUrl('HTTPS://ok'), 'HTTPS://ok')
    })

    test('scripts: values are inserted as JSON that cannot close the element', () => {
        const output = html`<script>const data = ${{ name: '</script><script>alert(1)</script>', line: '\u2028' }}</script>`.toString()
        assert.equal(
            output,
            '<script>const data = {"name":"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e","line":"\\u2028"}</script>',
        )
        assert.equal(html`<script>${undefined}</script>`.toString(), '<script>null</script>')
        assert.equal(html`<script>x</script><p>${'<'}</p>`.toString(), '<script>x</script><p>&lt;</p>')
        assert.throws(() => html`<script>${html`<b>`}</script>`, UnsafeInterpolationError)
    })

    test('title and textarea contents are escaped as text', () => {
        assert.equal(html`<title>${'</title><script>'}</title>`.toString(), '<title>&lt;/title&gt;&lt;script&gt;</title>')
        assert.equal(html`<textarea>${'</textarea>'}</textarea>`.toString(), '<textarea>&lt;/textarea&gt;</textarea>')
    })

    test('an object inside a tag is a list of attributes', () => {
        assert.equal(
            html`<input ${{ name: 'email', required: true, disabled: false, value: '"x"', href: 'javascript:y' }}>`.toString(),
            '<input name="email" required value="&quot;x&quot;" href="about:invalid#unsafe">',
        )
        assert.throws(() => html`<div ${{ onclick: 'alert(1)' }}>`, { code: 'E_UNSAFE_INTERPOLATION', message: /event handler/ })
        assert.throws(() => html`<div ${{ 'a b': 1 }}>`, { message: '"a b" is not an attribute name.' })
        assert.throws(() => html`<div ${'class="x"'}>`, { message: /interpolate an object of attributes/ })
    })

    test('places where no escaping is safe refuse values, saying what to do', () => {
        assert.throws(() => html`<button onclick="go(${1})">`, {
            code: 'E_UNSAFE_INTERPOLATION',
            message:
                'A value cannot go in the event handler attribute onclick: no escaping makes that safe. Put the value in a data- attribute and read it from a script.',
        })
        assert.throws(() => html`<input value=${'x'}>`, { message: 'The attribute value needs quotes around its value: value="${…}".' })
        assert.throws(() => html`<div data-${'x'}="1">`, { message: /cannot be part of an attribute name/ })
        assert.throws(() => html`<!-- ${'x'} -->`, { message: 'A value cannot go inside an HTML comment.' })
        assert.throws(() => html`<style>${'x'}</style>`, {
            message: 'A value cannot go inside <style>. Use a class, or a style="…" attribute.',
        })
        // after the comment or style ends, values are text again
        assert.equal(html`<!-- note --><p>${'<'}</p>`.toString(), '<!-- note --><p>&lt;</p>')
        assert.equal(html`<style>p{}</style><p>${'<'}</p>`.toString(), '<style>p{}</style><p>&lt;</p>')
    })

    test('several values in one attribute, and attributes after quoted ones', () => {
        assert.equal(html`<a class="${'a'} ${'b"'}" href="${'/x'}" ${{ id: 'y' }}>`.toString(), '<a class="a b&quot;" href="/x" id="y">')
    })
})

describe('t()', () => {
    test('translations by locale, with placeholders', () => {
        const translator = new Translator(new Map([['fr', { 'Welcome, :name!': 'Bienvenue, :name !', ':NAME is here': ':NAME est là' }]]))
        assert.equal(translator.translate('Welcome, :name!', { name: 'Ada' }, 'fr'), 'Bienvenue, Ada !')
        assert.equal(translator.translate('Welcome, :name!', { name: 'Ada' }, 'fr-CA'), 'Bienvenue, Ada !')
        assert.equal(translator.translate(':NAME is here', { name: 'ada' }, 'fr'), 'ADA est là')
        assert.equal(translator.translate('Welcome, :Name!', { name: 'ada' }, 'de'), 'Welcome, Ada!')
        assert.equal(translator.translate('Untranslated', {}, 'fr'), 'Untranslated')
    })
})
