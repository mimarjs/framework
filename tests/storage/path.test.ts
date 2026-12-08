// Path containment: every hostile path is refused before a driver sees it, with a reason; ordinary paths are normalized.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { directoryPath, filePath, joinPath, UnsafePathError } from '../../src/storage/index.ts'

const hostile: readonly (readonly [path: string, reason: RegExp])[] = [
    ['../secret.txt', /a \.\. segment/],
    ['..', /a \.\. segment/],
    ['a/../../b', /a \.\. segment/],
    ['a/../b', /a \.\. segment/],
    ['avatars/..', /a \.\. segment/],
    ['./../x', /a \.\. segment/],
    ['a/b/../../../etc/passwd', /a \.\. segment/],
    ['/etc/passwd', /starts with \//],
    ['//server/share/x', /starts with \//],
    ['/', /starts with \//],
    ['C:/Windows/win.ini', /drive letter/],
    ['c:secret', /drive letter/],
    ['./c:secret', /drive letter/],
    ['.//C:/Windows', /drive letter/],
    ['..\\..\\boot.ini', /backslash/],
    ['a\\b.txt', /backslash/],
    ['avatars\\..\\..\\x', /backslash/],
    ['file.txt\0.png', /control character/],
    ['\0', /control character/],
    ['a\nb.txt', /control character/],
    ['a\rb.txt', /control character/],
    ['tab\there', /control character/],
    ['del\u007f', /control character/],
    ['x'.repeat(1025), /longer than 1024 bytes/],
    ['é'.repeat(513), /longer than 1024 bytes/],
]

describe('path containment', () => {
    for (const [path, reason] of hostile) {
        test(`refuses ${JSON.stringify(path.length > 40 ? `${path.slice(0, 40)}…` : path)}`, () => {
            for (const check of [filePath, directoryPath]) {
                assert.throws(
                    () => check(path),
                    (error) => error instanceof UnsafePathError && error.code === 'E_STORAGE_PATH' && reason.test(error.message),
                )
            }
        })
    }

    test('normalizes ordinary paths: dots and repeated slashes go, the rest stays as written', () => {
        assert.equal(filePath('reports/2026.csv'), 'reports/2026.csv')
        assert.equal(filePath('./reports//2026.csv'), 'reports/2026.csv')
        assert.equal(filePath('a/./b/./c.txt'), 'a/b/c.txt')
        assert.equal(filePath('..hidden/...txt'), '..hidden/...txt', 'dots inside a name are a name')
        assert.equal(filePath('%2e%2e/x'), '%2e%2e/x', 'paths are not URL-decoded: this is a folder named %2e%2e')
        assert.equal(filePath('ملف/файл 1.txt'), 'ملف/файл 1.txt')
        assert.equal(directoryPath(''), '')
        assert.equal(directoryPath('.'), '')
        assert.equal(directoryPath('reports/'), 'reports')
    })

    test('a file path names a file', () => {
        assert.throws(() => filePath(''), { message: 'The path "" cannot be used on a disk: it names no file.' })
        assert.throws(() => filePath('./'), { message: /names no file/ })
        assert.throws(() => filePath('reports/'), {
            message: 'The path "reports/" cannot be used on a disk: it ends with /, which names a folder, not a file.',
        })
        assert.throws(() => filePath(42 as unknown as string), {
            message: 'The path "42" cannot be used on a disk: a file path is text, not number.',
        })
    })

    test('refuses Windows device names and names ending in a dot or a space, on every system', () => {
        const device = /is reserved for a device on Windows \(CON, PRN, AUX, NUL, CONIN\$, CONOUT\$, COM0 to COM9, LPT0 to LPT9\)/
        const names = [
            'CON',
            'con',
            'prn',
            'Aux',
            'nul',
            'CONIN$',
            'conout$',
            'com0',
            'com1',
            'COM9',
            'LPT0',
            'lpt1',
            'LPT9',
            'com\u00b9',
            'LPT\u00b2',
            'lpt\u00b3',
        ]
        for (const name of names) {
            const paths = [name, `${name}.txt`, `${name}.tar.gz`, `reports/${name}`, `reports/${name}.csv/x.txt`, `${name} .txt`]
            for (const path of [...paths, `${name}:`, `${name}::$DATA`, `reports/${name} :x`]) {
                for (const check of [filePath, directoryPath]) {
                    assert.throws(
                        () => check(path),
                        (error) => error instanceof UnsafePathError && error.code === 'E_STORAGE_PATH' && device.test(error.message),
                        path,
                    )
                }
            }
        }
        assert.throws(() => filePath('reports/aux.txt'), {
            message:
                'The path "reports/aux.txt" cannot be used on a disk: the name "aux.txt" is reserved for a device on Windows (CON, PRN, AUX, NUL, CONIN$, CONOUT$, COM0 to COM9, LPT0 to LPT9), and refused on every system.',
        })
        const trailing = /ends with a dot or a space, which Windows drops/
        for (const path of ['a.', 'report.txt.', 'a ', 'reports./x.txt', 'reports /x.txt', '...', '.. ', 'x/. ', 'x/.. ']) {
            for (const check of [filePath, directoryPath]) {
                assert.throws(
                    () => check(path),
                    (error) => error instanceof UnsafePathError && error.code === 'E_STORAGE_PATH' && trailing.test(error.message),
                    path,
                )
            }
        }
        assert.throws(() => filePath('notes/draft.'), {
            message:
                'The path "notes/draft." cannot be used on a disk: the name "draft." ends with a dot or a space, which Windows drops, and is refused on every system.',
        })
        // Names that only look like them are names.
        for (const path of [
            'console.txt',
            'auxiliary/a.txt',
            'com10.txt',
            'lpt00.txt',
            'conin.txt',
            'com',
            'nul_1.txt',
            'my con.txt',
            '.hidden',
            'a.b',
            ' a',
            'a/./b',
        ]) {
            assert.equal(filePath(path), path.replace('/./', '/'), path)
        }
        assert.equal(directoryPath('./reports/.'), 'reports')
    })

    test('joinPath checks the folder and the name, and a name holds no /', () => {
        assert.equal(joinPath('avatars', 'a.png'), 'avatars/a.png')
        assert.equal(joinPath('', 'a.png'), 'a.png')
        assert.throws(() => joinPath('avatars', '../a.png'), { message: /a file name cannot contain \// })
        assert.throws(() => joinPath('../avatars', 'a.png'), { message: /a \.\. segment/ })
        assert.throws(() => joinPath('avatars', '..'), { message: /a \.\. segment/ })
    })

    test('the message says what to do', () => {
        assert.throws(() => filePath('/avatars/a.png'), {
            message:
                'The path "/avatars/a.png" cannot be used on a disk: it starts with /, but paths are relative to the disk; leave the / out.',
        })
    })
})
