import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { openScope, type ScopeApplication } from '../../src/scope/index.ts'
import { systemClock } from '../../src/support/index.ts'
import { HeadManager, head } from '../../src/view/head.ts'
import { Html, html, safeUrl, UnsafeInterpolationError } from '../../src/view/html.ts'
import { Translator } from '../../src/view/translate.ts'

const hostile = `"><script>alert(1)</script><img src=x onerror=alert(2)>'&`

/** `html` with static parts built at run time. */
function template(strings: readonly string[], ...values: unknown[]): string {
    return html(Object.assign([...strings], { raw: [...strings] }), ...values).toString()
}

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
            '<script>const data = {"name":"\\u003c\\/script\\u003e\\u003cscript\\u003ealert(1)\\u003c\\/script\\u003e","line":"\\u2028"}</script>',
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
        // keys that differ in case name the same attribute: each is checked
        assert.equal(html`<a ${{ HREF: 'javascript:y', href: '/x' }}>`.toString(), '<a href="about:invalid#unsafe" href="/x">')
        assert.throws(() => html`<div ${{ onclick: 'alert(1)' }}>`, { code: 'E_UNSAFE_INTERPOLATION', message: /event handler/ })
        assert.throws(() => html`<div ${{ 'a b': 1 }}>`, { message: '"a b" is not an attribute name.' })
        assert.throws(() => html`<div ${'class="x"'}>`, { message: /interpolate an object of attributes/ })
        // an "=" after the object gives what follows to its last attribute, or starts an attribute when it is empty
        assert.throws(() => html`<a ${{ href: true }} ="/static">x</a>`, {
            code: 'E_UNSAFE_INTERPOLATION',
            message:
                'An object of attributes cannot be followed by "=": what follows would be the value of its last attribute, or of none. Put the attribute in the object.',
        })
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
            html`<script><!--<script></script>\n${'</script>'}--></script><p>${'<'}</p>`.toString(),
            '<script><!--<script></script>\n"\\u003c\\/script\\u003e"--></script><p>&lt;</p>',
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
        // the content of an object is checked once the tag shows it is a refresh, wherever http-equiv is
        const content = { content: `0;url=${js}` }
        assert.equal(html`<meta http-equiv="refresh" ${content}>`.toString(), '<meta http-equiv="refresh" content="about:invalid#unsafe">')
        assert.equal(html`<meta ${content} http-equiv="refresh">`.toString(), '<meta content="about:invalid#unsafe" http-equiv="refresh">')
        assert.equal(
            html`<meta ${content} ${{ 'http-equiv': 'refresh' }}>`.toString(),
            '<meta content="about:invalid#unsafe" http-equiv="refresh">',
        )
        // a browser reads the first content of an object that names it twice: each one is checked
        assert.equal(
            html`<meta http-equiv="refresh" ${{ CONTENT: `0;url=${js}`, content: 'x' }}>`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe" content="x">',
        )
        assert.equal(
            html`<meta ${{ content: 'x', Content: `0;url=${js}` }} http-equiv="refresh">`.toString(),
            '<meta content="x" content="about:invalid#unsafe" http-equiv="refresh">',
        )
        // an http-equiv that may come from an object makes the static content a refresh too
        assert.equal(
            html`<meta ${{ 'http-equiv': 'refresh' }} content="0;url=${js}">`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe">',
        )
        assert.equal(
            html`<meta ${{ 'http-equiv': 'refresh' }} http-equiv="x" content="0;url=${js}">`.toString(),
            '<meta http-equiv="refresh" http-equiv="x" content="about:invalid#unsafe">',
        )
        assert.equal(
            html`<meta http-equiv="refresh" content="${5}; url=${'/next?a=1&b=2'}">`.toString(),
            '<meta http-equiv="refresh" content="5; url=/next?a=1&amp;b=2">',
        )
        // a refresh drops a quote before the URL, written &quot; or &quot
        assert.equal(
            html`<meta http-equiv="refresh" content="0;url=${`"${js}`}">`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe">',
        )
        assert.equal(
            html`<meta http-equiv="refresh" content="0;url=&quot ${js}">`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe">',
        )
        // every named reference that makes an ASCII character is read
        assert.equal(
            html`<meta http-equiv="refresh" content="0&semi;url=${js}">`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe">',
        )
        assert.equal(
            html`<meta http-equiv="refresh" content="0;url&equals;${js}">`.toString(),
            '<meta http-equiv="refresh" content="about:invalid#unsafe">',
        )
        // names are case-sensitive: &EQUALS; is not one, and a browser reads this URL as a relative one
        assert.equal(
            html`<meta http-equiv="&#x52;efresh" content="0;URL&EQUALS;${js}">`.toString(),
            '<meta http-equiv="&#x52;efresh" content="0;URL&EQUALS;javascript:alert(1)">',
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

describe('html: SVG and MathML', () => {
    const js = 'javascript:alert(1)'
    const unsafe = 'about:invalid#unsafe'
    const refused = { code: 'E_UNSAFE_INTERPOLATION' }

    test('inside <svg>, title, textarea and the like hold markup, which is checked', () => {
        for (const element of ['title', 'desc', 'foreignObject', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']) {
            assert.equal(
                template([`<svg><${element}><a href="`, `">x</a></${element}></svg>`], js),
                `<svg><${element}><a href="${unsafe}">x</a></${element}></svg>`,
                element,
            )
        }
        assert.equal(html`<svg><title/><a href="${js}">x</a></svg>`.toString(), `<svg><title/><a href="${unsafe}">x</a></svg>`)
        assert.equal(
            html`<math><mi><a href="${js}">x</a></mi><annotation-xml encoding="text/html"><a href="${js}">y</a></annotation-xml></math>`.toString(),
            `<math><mi><a href="${unsafe}">x</a></mi><annotation-xml encoding="text/html"><a href="${unsafe}">y</a></annotation-xml></math>`,
        )
        // text stays text, escaped
        assert.equal(
            html`<svg><title>${'<b>'}</title><text>${'a & b'}</text></svg>`.toString(),
            '<svg><title>&lt;b&gt;</title><text>a &amp; b</text></svg>',
        )
    })

    test('a value inside an SVG or MathML <script> or <style> is refused', () => {
        assert.throws(() => html`<svg><script>${'alert(1)'}</script></svg>`, {
            ...refused,
            message:
                'A value cannot go inside <script> or <style> within <svg> or <math>: a browser reads character references there and runs or applies the text. Put the value in a data- attribute, or the script or style outside the <svg>.',
        })
        assert.throws(() => html`<svg><style>${'x'}</style></svg>`, refused)
        assert.throws(() => html`<math><style>${'x'}</style></math>`, refused)
        // a CDATA section's text is the script's text, as it is written
        assert.throws(() => html`<svg><script><![CDATA[ var a = ${'1; alert(1)'} ]]></script></svg>`, refused)
        assert.throws(() => html`<svg><style><![CDATA[ a { color: ${'red'} } ]]></style></svg>`, refused)
        // a script in the HTML content of an SVG is an HTML script
        assert.equal(
            html`<svg><foreignObject><script>var a = ${'</script>'}</script></foreignObject></svg>`.toString(),
            '<svg><foreignObject><script>var a = "\\u003c\\/script\\u003e"</script></foreignObject></svg>',
        )
    })

    test('<![CDATA[ … ]]> inside <svg> holds text up to ]]>', () => {
        assert.equal(html`<svg><text><![CDATA[${'a < b'}]]></text></svg>`.toString(), '<svg><text><![CDATA[a &lt; b]]></text></svg>')
        // in HTML it is a comment up to the first >, as before
        assert.throws(() => html`<p><![CDATA[${'x'}]]></p>`, { message: 'A value cannot go inside <!…> or <?…>.' })
        // what follows ]]> is markup
        assert.equal(
            html`<svg><![CDATA[ > <title> ]]><a href="${js}">x</a></svg>`.toString(),
            `<svg><![CDATA[ > <title> ]]><a href="${unsafe}">x</a></svg>`,
        )
        // a value cannot complete the ]]> that ends it
        assert.throws(() => html`<svg><![CDATA[${']]'}><a href="${js}">]]></svg>`, {
            ...refused,
            message: 'A value inside <![CDATA[ … ]]> cannot be next to "]" or ">": it could end the section.',
        })
        assert.throws(() => html`<svg><![CDATA[]${']'}>]]></svg>`, refused)
        assert.throws(() => html`<svg><![CDATA[]${''}]><a href="${js}">]]></svg>`, refused)
    })

    test('the HTML tags that end SVG and MathML content end it', () => {
        assert.equal(
            html`<svg><p><textarea><a title="</textarea><a href='${js}'>">x</a></textarea></p></svg>`.toString(),
            `<svg><p><textarea><a title="</textarea><a href='${unsafe}'>">x</a></textarea></p></svg>`,
        )
        // font ends it only with color, face or size
        assert.equal(
            html`<svg><font color="red"><textarea>${'</textarea>'}</textarea></font></svg>`.toString(),
            '<svg><font color="red"><textarea>&lt;/textarea&gt;</textarea></font></svg>',
        )
        assert.equal(
            html`<svg><font><title><a href="${js}">x</a></title></font></svg>`.toString(),
            `<svg><font><title><a href="${unsafe}">x</a></title></font></svg>`,
        )
        assert.throws(() => html`<svg><font ${{ color: 'red' }}><title></title></font></svg>`, refused)
        // an encoding written with references is read
        assert.throws(
            () =>
                html`<math><annotation-xml encoding="text&sol;html"><textarea><a title="</textarea><img src=x onerror='${'alert(1)'}'>"></textarea></annotation-xml></math>`,
            { ...refused, message: /event handler attribute onerror/ },
        )
        // </svg> and </foreignObject> end their elements
        assert.equal(html`<svg></svg><title>${'</title>'}</title>`.toString(), '<svg></svg><title>&lt;/title&gt;</title>')
        assert.equal(
            html`<svg><foreignObject><p>${'<'}</p></foreignObject><title><a href="${js}">x</a></title></svg>`.toString(),
            `<svg><foreignObject><p>&lt;</p></foreignObject><title><a href="${unsafe}">x</a></title></svg>`,
        )
    })

    test('integration points, self-closing tags and the HTML tags that end the content are read as the standard says', () => {
        const htmlStyle = { ...refused, message: 'A value cannot go inside <style>. Use a class, or a style="…" attribute.' }
        const foreignStyle = { ...refused, message: /^A value cannot go inside <script> or <style> within <svg> or <math>/ }
        const style = (prefix: string) => () => template([`${prefix}<style>`, '</style>'], 'x')
        // <font> ends SVG and MathML content with color, face or size, and only then
        for (const attribute of ['color', 'face', 'size']) assert.throws(style(`<svg><font ${attribute}="1">`), htmlStyle, attribute)
        assert.throws(style('<svg><font class="x">'), foreignStyle)
        // <annotation-xml> holds HTML with these encodings, in any case
        for (const encoding of ['text/html', 'TEXT/HTML', 'application/xhtml+xml'])
            assert.throws(style(`<math><annotation-xml encoding="${encoding}">`), htmlStyle, encoding)
        assert.throws(style('<math><annotation-xml encoding="application/mathml+xml">'), foreignStyle)
        assert.throws(style('<math><annotation-xml>'), foreignStyle)
        // <svg> inside <annotation-xml> is SVG whatever the encoding, with its own integration points; elsewhere in
        // MathML it is a MathML element
        assert.throws(style('<math><annotation-xml><svg>'), foreignStyle)
        assert.throws(style('<math><annotation-xml><svg><foreignObject>'), htmlStyle)
        assert.throws(style('<math><mrow><svg><foreignObject>'), foreignStyle)
        // the MathML text integration points hold HTML start tags, except <mglyph> and <malignmark>
        for (const point of ['mi', 'mo', 'mn', 'ms', 'mtext']) assert.throws(style(`<math><${point}>`), htmlStyle, point)
        assert.throws(style('<math><mi><mglyph>'), foreignStyle)
        assert.throws(style('<math><mtext><malignmark>'), foreignStyle)
        // a self-closing tag in SVG or MathML holds nothing
        assert.throws(style('<svg><foreignObject/>'), foreignStyle)
        assert.throws(style('<svg><desc/>'), foreignStyle)
        assert.throws(style('<math><mi/>'), foreignStyle)
        assert.throws(style('<svg><foreignObject>'), htmlStyle)
    })

    test('SVG animation attributes are checked like URLs', () => {
        assert.equal(
            html`<svg><animate attributeName="href" to="${js}"/></svg>`.toString(),
            `<svg><animate attributeName="href" to="${unsafe}"/></svg>`,
        )
        assert.equal(
            html`<svg><set attributeName="href" from="${js}"/></svg>`.toString(),
            `<svg><set attributeName="href" from="${unsafe}"/></svg>`,
        )
        assert.equal(html`<svg><animate by="${js}"/></svg>`.toString(), `<svg><animate by="${unsafe}"/></svg>`)
        assert.equal(html`<svg><animate values="${`#a;${js}`}"/></svg>`.toString(), `<svg><animate values="${unsafe}"/></svg>`)
        assert.equal(
            html`<svg><set ${{ attributeName: 'href', to: js }}/></svg>`.toString(),
            `<svg><set attributename="href" to="${unsafe}"/></svg>`,
        )
        assert.equal(html`<svg><animate values="${'#a;#b'}" to="${'1'}"/></svg>`.toString(), '<svg><animate values="#a;#b" to="1"/></svg>')
    })

    test('where html cannot tell how a browser reads the rest, later values are refused', () => {
        const unsure = { ...refused, message: /^A value cannot follow / }
        assert.throws(() => html`<math><annotation-xml encoding="${'text/html'}"></annotation-xml></math>`, refused)
        assert.throws(() => html`<math><annotation-xml ${{ encoding: 'text/html' }}></annotation-xml></math>`, refused)
        assert.throws(() => html`<svg></g><title><a href="${js}">x</a></title></svg>`, {
            ...refused,
            message:
                'A value cannot follow </g> inside <svg>: it has no start tag there, and a browser may read the rest of the template in another way than html does. Close each element inside <svg> or <math> with its own end tag.',
        })
        assert.throws(() => html`<svg><foreignObject><table><tr><td>${'x'}</td></tr></table></foreignObject></svg>`, unsure)
        assert.throws(() => html`<svg><foreignObject><p><b>x</p>y</foreignObject><title><a href="${js}">x</a></title></svg>`, unsure)
        // a browser opens <b> again before the <svg>: the end tags inside the <svg> stop at it
        assert.throws(() => html`<math><mi><p><b></p><svg><foreignObject>x</foreignObject><script></math>${'alert(1)'}`, unsure)
        assert.throws(() => html`<math><mi><p><b></p><svg><script></mi>${'alert(1)'}`, unsure)
        assert.equal(
            html`<math><mi><p><b></p><svg><g></g></svg>${'x'}</mi></math>`.toString(),
            '<math><mi><p><b></p><svg><g></g></svg>x</mi></math>',
        )
        // values before the doubt are fine
        assert.equal(html`<svg><text>${'a'}</text></g></svg>`.toString(), '<svg><text>a</text></g></svg>')
    })

    test('inside <select>, values after <svg> or <math> are refused: browsers differ on whether it starts their content', () => {
        assert.throws(() => html`<select><svg><textarea><a title="</textarea><img src=x onerror='${'alert(1)'}'>"></a>`, {
            ...refused,
            message:
                'A value cannot follow <svg> inside <select>: browsers differ on whether it starts SVG content there, and read the rest of the template in different ways. Put the <svg> outside the <select>.',
        })
        assert.throws(() => html`<SELECT name="a"><option>x<math><mi>${'y'}</mi></math>`, refused)
        assert.throws(() => html`<select>${html`<svg>${'x'}</svg>`}</select>`, {
            ...refused,
            message:
                'Markup with <svg> cannot go inside <select>: browsers differ on whether it starts SVG content there. Put the <svg> outside the <select>.',
        })
        // after the <select> ends, <svg> is read as usual
        assert.equal(
            html`<select><option>${'a'}</option></select><svg><title>${'b'}</title></svg>`.toString(),
            '<select><option>a</option></select><svg><title>b</title></svg>',
        )
    })

    test('markup from another template is read where it lands', () => {
        assert.equal(
            html`<svg>${html`<title>${'Logo'}</title>`}<a href="${js}">x</a></svg>`.toString(),
            `<svg><title>Logo</title><a href="${unsafe}">x</a></svg>`,
        )
        // markup checked as HTML that a browser reads as SVG
        assert.throws(() => html`<svg>${html`<title><a href="${js}">x</a></title>`}</svg>`, {
            ...refused,
            message:
                'Markup with <title> holding other tags cannot go inside <svg> or <math>: it was checked as HTML, and a browser reads it as SVG or MathML. Write it in the same template as the <svg>.',
        })
        // a value in a <script> was written as JavaScript; inside SVG, a browser reads character references in it
        assert.throws(() => html`<svg>${html`<script>x(${1})</script>`}</svg>`, {
            ...refused,
            message:
                'Markup with a <script> holding code cannot go inside <svg> or <math>: it was checked as HTML, and a browser reads character references in it there. Put the script outside the <svg>.',
        })
        assert.equal(html`<svg>${html`<script href="${'/a.js'}"></script>`}</svg>`.toString(), '<svg><script href="/a.js"></script></svg>')
        assert.throws(() => html`<svg>${html`<![CDATA[ > ]]>${'x'}`}</svg>`, {
            ...refused,
            message:
                'Markup with <![CDATA[ … > … ]]> cannot go inside <svg> or <math>: it was checked as HTML, where it ends at the first >, and a browser reads it as SVG or MathML, where it ends at ]]>. Write it in the same template as the <svg>.',
        })
        // markup that ends the SVG content: what follows is read as HTML
        assert.equal(
            html`<svg>${html`<p>x</p>`}<textarea>${'</textarea>'}</textarea></svg>`.toString(),
            '<svg><p>x</p><textarea>&lt;/textarea&gt;</textarea></svg>',
        )
        // markup that starts SVG content
        assert.equal(
            html`<div>${html.raw('<svg>')}<title><a href="${js}">x</a></title></div>`.toString(),
            `<div><svg><title><a href="${unsafe}">x</a></title></div>`,
        )
        // markup that opens an element whose content is not markup, or <noscript>
        for (const element of ['noscript', 'xmp', 'iframe', 'noembed', 'noframes', 'title', 'textarea']) {
            assert.throws(
                () =>
                    template(
                        ['', `<a title="</${element}><img src=x onerror='`, `'>"></a></${element}>`],
                        html.raw(`<${element}>`),
                        'alert(1)',
                    ),
                refused,
                element,
            )
        }
        assert.throws(() => html`${html.raw('<script>')}var a = "x ${'y'} z"</script>`, refused)
        assert.throws(() => html`${html.raw('<STYLE media="print">')}${'x'}</style>`, refused)
        // markup that ends inside a tag or a comment: what follows is read from there
        assert.throws(() => html`${html.raw('<nosc')}${html.raw('ript>')}<a title="</noscript><img src=x onerror='${'alert(1)'}'>">`, {
            ...refused,
            message:
                'Markup inserted here cannot end inside a tag: html reads it to know how a browser reads the rest of the template. Close the tag in the same markup.',
        })
        assert.throws(() => html`<div>${html`<a title="${'x'}`}"></a></div>`, refused)
        assert.throws(() => html`${html.raw('<!-- ')}<a title="--><img src=x onerror='${'alert(1)'}'>">`, refused)
        // markup made by html from a template that ends outside any tag is not read again
        assert.equal(html`<p>${html`<b title="${'"'}">x</b>`}${'y'}</p>`.toString(), '<p><b title="&quot;">x</b>y</p>')
        // a template with no values, or a list holding markup from html.raw(), is read where it lands
        assert.throws(() => html`${html`<!-- `}<a title="--><img src=x onerror='${'alert(1)'}'>">`, refused)
        assert.throws(() => html`${[html`<b>${1}</b>`, html.raw('<!-- ')]}<a title="--><img src=x onerror='${'alert(1)'}'>">`, refused)
    })

    test('markup from html.raw() holds no value: it is read to know where it leaves the template, and not refused', () => {
        const svg =
            '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
            '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style type="text/css"><![CDATA[ .st0{fill:#fff;} g > path { stroke: none } ]]></style>' +
            '<script><![CDATA[ if (a > b) c() ]]></script><g><path class="st0" d="M0 0"/></g></svg>'
        assert.equal(
            html`<p class="${'a'}">${html.raw(svg)}<a href="${js}">${'<b>'}</a></p>`.toString(),
            `<p class="a">${svg}<a href="${unsafe}">&lt;b&gt;</a></p>`,
        )
        assert.equal(
            html`<textarea>${html.raw('</textarea><b>')}</b><a href="${js}">x</a>`.toString(),
            `<textarea></textarea><b></b><a href="${unsafe}">x</a>`,
        )
        // where it leaves the reader decides how later values are read
        assert.throws(() => html`${html.raw('<svg><style>')}${'x'}</style></svg>`, refused)
        assert.throws(() => html`<textarea>${html.raw('</textarea>')}<img src=x onerror="${'alert(1)'}">`, refused)
        assert.throws(() => html`<select>${html.raw('<svg>')}</svg></select><a href="${js}">x</a>`, {
            ...refused,
            message: /^A value cannot follow <svg> inside <select>/,
        })
    })

    test('markup made by html is read again only where it lands in another state than the one it was made in', () => {
        // made where it lands: not read again, nor refused
        assert.equal(
            html`<p>${html`<svg><style><![CDATA[ a > b {} ]]></style><text>${'x'}</text></svg>`}${'y'}</p>`.toString(),
            '<p><svg><style><![CDATA[ a > b {} ]]></style><text>x</text></svg>y</p>',
        )
        // markup that leaves SVG content open, or a doubt, is read: what follows is read from there
        assert.equal(
            html`${html`<svg><text>${'a'}</text>`}<textarea><a title="</textarea><img src=x onerror='${'y'}'>"></a></textarea></svg>`.toString(),
            `<svg><text>a</text><textarea><a title="</textarea><img src=x onerror='y'>"></a></textarea></svg>`,
        )
        assert.throws(() => html`${html`<svg><text>${'a'}</text></g></svg>`}<a href="${js}">x</a>`, refused)
        // read where it was made, it is read as it was checked: nothing is refused
        assert.equal(html`${html`<svg><textarea><a>${'x'}</a></textarea>`}</svg>`.toString(), '<svg><textarea><a>x</a></textarea></svg>')
        // inside <select> or <noscript>, it is read
        assert.equal(html`<select>${html`<option>${'a'}</option>`}</select>`.toString(), '<select><option>a</option></select>')
        assert.throws(() => html`<noscript>${html`<a title="</noscript>">${'x'}</a>`}</noscript><a href="${js}">`, refused)
        // inside an element whose content is not markup, markup made by html that ends it was checked as markup of its own
        for (const element of ['textarea', 'title', 'xmp', 'iframe']) {
            const end = html(Object.assign([`</${element}>`, ''], { raw: [`</${element}>`, ''] }) as never, '')
            assert.throws(
                () => template([`<${element}>`, '<img src=x onerror="', '">'], end, 'alert(1)'),
                {
                    ...refused,
                    message: `Markup inserted inside <${element}> cannot hold its end tag: it was checked as markup of its own, and a browser reads it as text up to there. Write it in the same template.`,
                },
                element,
            )
        }
        // made by html only: markup made with the constructor is read where it lands, as markup from html.raw() is
        const Made = Object.getPrototypeOf(html`a${1}`).constructor
        const made = new Made('<!--', true, Symbol('made'))
        assert.throws(() => html`${made}<a title="--><img src=x onerror='${'alert(1)'}'>">`, refused)
    })
})

describe('html: JavaScript in <script>', () => {
    const json = { code: 'E_UNSAFE_INTERPOLATION', message: /^A value inside <script> is inserted as a complete JSON literal/ }

    test('a value inside a JavaScript string, template literal, comment or regular expression is refused', () => {
        assert.throws(() => html`<script>var a = "x ${';alert(1);//'} y"</script>`, {
            code: 'E_UNSAFE_INTERPOLATION',
            message: `A value inside <script> is inserted as a complete JSON literal, so it cannot go inside a string, template literal, comment or regular expression. Put it in the code and join it there: "Hello, " + \${…}.`,
        })
        assert.throws(() => html`<script>var a = 'x ${'y'} z'</script>`, json)
        assert.throws(() => html`<script>var a = \`x ${'y'} z\`</script>`, json)
        const quotes = {
            code: 'E_UNSAFE_INTERPOLATION',
            message: `A value inside <script> is inserted as a complete JSON literal, quotes included: remove the quotes around \${…}.`,
        }
        assert.throws(() => html`<script>var a = "${'y'} b"</script>`, quotes)
        assert.throws(() => html`<script>var a = 'b ${'y'}'</script>`, quotes)
        assert.throws(() => html`<script>var a = \`${'y'}\`</script>`, quotes)
        assert.throws(() => html`<script>var a = \`\${b} ${'y'}\`</script>`, json)
        assert.throws(() => html`<script>// note ${'y'}\n</script>`, json)
        assert.throws(() => html`<script>/* ${'y'} */</script>`, json)
        assert.throws(() => html`<script>#!/usr/bin/env node ${'y'}\n</script>`, json)
        assert.throws(() => html`<script>a\n--> ${'y'}\n</script>`, json)
        assert.throws(() => html`<script>var a = /x ${'y'}/</script>`, json)
        assert.throws(() => html`<script>var a = b <!-- ${'y'}\n</script>`, json)
        assert.throws(() => html`<script type="module">var a = "x ${'y'}"</script>`, json)
        assert.throws(() => html`<script type="application/json">{"a": "x ${'y'}"}</script>`, json)
        // a type written with references is read
        assert.throws(() => html`<script type="text&sol;javascript">var a = "x ${'y'} z"</script>`, json)
        // the first type attribute counts: one from an object before the static one may make it JavaScript
        assert.throws(() => html`<script ${{ type: 'text/javascript' }} type="text/x-template">var a = "x ${'y'} z"</script>`, json)
        // after } a / divides in an expression and starts a regular expression after a block: both readings count
        assert.throws(() => html`<script>if (a) {} / ${1} /.test(b)</script>`, json)
        assert.throws(() => html`<script>x = {} / 2; y = "/ ${1}"</script>`, json)
        // so do both readings after yield, await and of, which are keywords in some code and names in other code
        for (const word of ['yield', 'await', 'of']) {
            assert.throws(() => template([`<script>x = ${word} / `, ' /.source</script>'], 1), json, word)
        }
        // a regular expression after export default
        assert.throws(() => html`<script type="module">export default /"/; window.x = "a ${';alert(1);'} b"; //"</script>`, json)
    })

    test('a value in code is allowed, also inside the substitutions of a template literal and after a regular expression', () => {
        assert.equal(html`<script>var a = \`x\${ ${'y'} }z\`</script>`.toString(), `<script>var a = \`x\${ "y" }z\`</script>`)
        assert.equal(html`<script>if (a) /"/.test(b); var c = ${1}</script>`.toString(), '<script>if (a) /"/.test(b); var c = 1</script>')
        assert.equal(
            html`<script>var a = (b) / 2; var c = "/"; var d = ${1}</script>`.toString(),
            '<script>var a = (b) / 2; var c = "/"; var d = 1</script>',
        )
        assert.equal(
            html`<script>var a = ${2} / 2, b = '/'; f(${'x'})</script>`.toString(),
            `<script>var a = 2 / 2, b = '/'; f("x")</script>`,
        )
        assert.equal(html`<script>var a = /'/g; // it's\nf(${1})</script>`.toString(), `<script>var a = /'/g; // it's\nf(1)</script>`)
        // a / inside a class of a regular expression does not end it
        assert.equal(html`<script>var a = /[/"]/; f(${1})</script>`.toString(), '<script>var a = /[/"]/; f(1)</script>')
        assert.equal(
            html`<script type="module">export default /"/; f(${1})</script>`.toString(),
            '<script type="module">export default /"/; f(1)</script>',
        )
        // after these words a / starts a regular expression
        for (const word of ['return', 'typeof', 'instanceof', 'in', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'extends']) {
            assert.equal(template([`<script>${word} /"/; f(`, ')</script>'], 1), `<script>${word} /"/; f(1)</script>`, word)
        }
        // after a property of that name it divides
        assert.equal(html`<script>a = b.return / ${1} / 2</script>`.toString(), '<script>a = b.return / 1 / 2</script>')
        // and after a number, its decimal point included
        assert.equal(html`<script>a = 1. / ${1} / 2.5</script>`.toString(), '<script>a = 1. / 1 / 2.5</script>')
        // `#!` at the very start ends with its line
        assert.equal(html`<script>#!/usr/bin/env node\nf(${1})</script>`.toString(), '<script>#!/usr/bin/env node\nf(1)</script>')
        // `-->` starts a comment only at the start of a line
        assert.equal(html`<script>while (i --> ${0}) f()</script>`.toString(), '<script>while (i --> 0) f()</script>')
        // a script that is neither JavaScript nor JSON is not read as JavaScript
        assert.equal(
            html`<script type="text/x-template"><p>It's ${'x'}</p></script>`.toString(),
            `<script type="text/x-template"><p>It's "x"</p></script>`,
        )
        assert.equal(
            html`<script type="text/x-template" ${{ type: 'module' }}><p>It's ${'x'}</p></script>`.toString(),
            `<script type="text/x-template" type="module"><p>It's "x"</p></script>`,
        )
    })

    test('quotes, backticks, $ and / in a script value are escaped', () => {
        const value = { text: `'\`\${x}</` }
        const output = html`<script>var a = ${value}</script>`.toString()
        assert.equal(output, '<script>var a = {"text":"\\u0027\\u0060\\u0024{x}\\u003c\\/"}</script>')
        assert.deepEqual(JSON.parse(output.slice('<script>var a = '.length, -'</script>'.length)), value)
    })
})

describe('html: noscript', () => {
    test('noscript content is read as markup, and checked', () => {
        const js = 'javascript:alert(1)'
        assert.equal(
            html`<noscript><a href="${js}">x</a></noscript>`.toString(),
            '<noscript><a href="about:invalid#unsafe">x</a></noscript>',
        )
        assert.throws(() => html`<noscript><img src="x.png" onerror="${'alert(1)'}"></noscript>`, { message: /event handler/ })
        assert.equal(
            html`<noscript><p>${'</noscript>'}</p></noscript><p>${'<'}</p>`.toString(),
            '<noscript><p>&lt;/noscript&gt;</p></noscript><p>&lt;</p>',
        )
        // with scripting on, a browser ends <noscript> at the first </noscript, wherever it is
        const unsure = { code: 'E_UNSAFE_INTERPOLATION', message: /^A value cannot follow / }
        assert.throws(() => html`<noscript><a title="</noscript><a href='${js}'>">x</a></noscript>`, {
            code: 'E_UNSAFE_INTERPOLATION',
            message:
                'A value cannot follow a </noscript that does not end the <noscript> element as markup: with scripting on, a browser ends the element there, and reads the rest of the template in another way than html does. Keep </noscript out of attributes, comments and elements such as <style> inside <noscript>.',
        })
        assert.throws(() => html`<noscript><style></noscript><a href="${js}"></style></noscript>`, unsure)
        assert.throws(() => html`<noscript><!-- </noscript> --><p>${'x'}</p></noscript>`, unsure)
        assert.throws(() => html`<noscript><a title="</nos${'cript '}"></noscript>`, {
            code: 'E_UNSAFE_INTERPOLATION',
            message: 'A value inside <noscript> cannot follow "<" or "</": it could end the element.',
        })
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
