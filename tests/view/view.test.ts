import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { openScope, type ScopeApplication } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { HeadManager, head } from '../../src/view/head.ts'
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

    test('a value cannot be a tag name', () => {
        const refused = { code: 'E_UNSAFE_INTERPOLATION', message: /^A value cannot be a tag name\./ }
        assert.throws(() => html`<${'img src=x onerror=alert(1)'}>`, refused)
        assert.throws(() => html`<${'a'} href="${'javascript:alert(1)'}">x</a>`, refused)
        assert.throws(() => html`<${'a'} onclick="${'alert(1)'}">x</a>`, refused)
        assert.throws(() => html`<p>x</${'p'}>`, refused)
        assert.throws(() => html`<h${1}>title</h1>`, refused)
        // inside <title> and <textarea> a value after < could end the element
        assert.throws(() => html`<textarea></${'textarea'}><a href="${'javascript:alert(1)'}">x</a></textarea>`, refused)
        assert.throws(() => html`<title><${'/title'}></title>`, refused)
        // a < followed by a space is text
        assert.equal(html`<p>1 < ${2}</p>`.toString(), '<p>1 < 2</p>')
    })

    test('URL attributes: the whole value is checked, static text and values together', () => {
        const js = 'javascript:alert(1)'
        const unsafe = '<a href="about:invalid#unsafe">x</a>'
        assert.equal(html`<a href="${''}${js}">x</a>`.toString(), unsafe)
        assert.equal(html`<a href=" ${js}">x</a>`.toString(), unsafe)
        assert.equal(html`<a href="${'java'}${'script:alert(1)'}">x</a>`.toString(), unsafe)
        assert.equal(html`<a href="java${'script:alert(1)'}">x</a>`.toString(), unsafe)
        assert.equal(html`<a href="${'javascript'}:${'alert(1)'}">x</a>`.toString(), unsafe)
        assert.equal(html`<a href='${''}${js}'>x</a>`.toString(), `<a href='about:invalid#unsafe'>x</a>`)
        // character references in the static text are read as the browser reads them
        assert.equal(html`<a href="&${'#106;avascript:alert(1)'}">x</a>`.toString(), unsafe)
        assert.equal(html`<a href="${'javascript'}&colon;${'alert(1)'}">x</a>`.toString(), unsafe)
        // a value's own & is escaped, so it cannot start a reference
        assert.equal(html`<a href="${'&#106;avascript:alert(1)'}">x</a>`.toString(), '<a href="&amp;#106;avascript:alert(1)">x</a>')
        // safe URLs keep their static text
        assert.equal(html`<a href="${'/posts'}/${1}?q=${'a&b'}">x</a>`.toString(), '<a href="/posts/1?q=a&amp;b">x</a>')
        assert.equal(html`<img src="https://${'cdn.example'}/${'a.png'}">`.toString(), '<img src="https://cdn.example/a.png">')
    })

    test('scripts: a value between quotes is refused, since it brings its own', () => {
        const refused = { code: 'E_UNSAFE_INTERPOLATION', message: /complete JSON literal/ }
        assert.throws(() => html`<script>var a = "${';alert(1);//'}"</script>`, refused)
        assert.throws(() => html`<script>var a = '${'x'}'</script>`, refused)
        assert.throws(() => html`<script>var a = \`${'x'}\`</script>`, refused)
        assert.throws(() => html`<script>var a = "x ${'y'}"</script>`, refused)
        assert.equal(html`<script>var a = ${'x'}, b = [${1}]</script>`.toString(), '<script>var a = "x", b = [1]</script>')
    })

    test('scripts: the element ends where the browser ends it', () => {
        // inside <!-- … <script>, a </script> does not end the element
        assert.equal(
            html`<script><!--<script></script>${'</script>'}--></script><p>${'<'}</p>`.toString(),
            '<script><!--<script></script>"\\u003c/script\\u003e"--></script><p>&lt;</p>',
        )
        // </scripts> is not the end tag
        assert.equal(html`<script>"</scripts>"; ${'<'}</script>`.toString(), '<script>"</scripts>"; "\\u003c"</script>')
        assert.throws(() => html`<script>x <!-${-1}</script>`, { code: 'E_UNSAFE_INTERPOLATION' })
    })

    test('srcdoc is refused; a refresh is checked like a URL', () => {
        assert.throws(() => html`<iframe srcdoc="${'<script>alert(1)</script>'}"></iframe>`, {
            code: 'E_UNSAFE_INTERPOLATION',
            message: /srcdoc/,
        })
        assert.throws(() => html`<iframe ${{ srcdoc: '<script>alert(1)</script>' }}></iframe>`, { message: /srcdoc/ })
        const js = 'javascript:alert(1)'
        assert.equal(
            html`<meta http-equiv="refresh" content="0;url=${js}">`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe">',
        )
        assert.equal(
            html`<meta content="5; URL='${'data:text/html,x'}'" http-equiv="Refresh">`.toString(),
            '<meta content="about:invalid#unsafe" http-equiv="Refresh">',
        )
        assert.equal(
            html`<meta ${{ 'http-equiv': 'refresh', content: `0; ${js}` }}>`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe">',
        )
        assert.equal(
            html`<meta http-equiv="refresh" content="${5}; url=${'/next?a=1&b=2'}">`.toString(),
            '<meta http-equiv="refresh" content="5; url=/next?a=1&amp;b=2">',
        )
        // other meta tags are not refreshes
        assert.equal(
            html`<meta name="description" content="${'3 steps: easy'}">`.toString(),
            '<meta name="description" content="3 steps: easy">',
        )
    })

    test('two attribute objects in a row do not run together', () => {
        assert.equal(html`<a ${{ o: true }}${{ nclick: 'x' }}>`.toString(), '<a o nclick="x">')
        assert.equal(html`<a ${{ id: 'y' }}class="z">`.toString(), '<a id="y" class="z">')
    })
})

describe('head()', () => {
    test("a title goes into the title template as it is, $' and $& included", () => {
        const heads = new HeadManager()
        heads.defaults({ titleTemplate: '%s · Acme', title: "Prices in $' and $&" })
        const app: ScopeApplication = {
            environment: 'testing',
            clock: systemClock,
            timeZone: 'UTC',
            resolve: <T>() => heads as T,
            report: () => {},
        }
        const output = openScope(app, 'test').run(() => head().toString())
        assert.ok(output.includes('<title>Prices in $&#39; and $&amp; · Acme</title>'), output)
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
