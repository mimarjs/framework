// Fuzz tests for .env files: whatever a file holds, reading it never throws, and `${NAME}` expansion keeps the file's
// keys, gives text for every value, leaves a value without a reference as it was and keeps `\${` as a literal `${`.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseEnv } from 'node:util'
import { interpolate } from '../../src/env/env.ts'
import { ascii, forAll, type Random } from '../fixtures/fuzz.ts'

const names = ['APP_NAME', 'PORT', 'A', 'B', '_X', 'constructor', '__proto__', 'toString', 'hasOwnProperty']
const pieces = [...ascii, '${', '}', '\\${', '$', '\\', '"', "'", '`', '#', '=', '\n', '\r\n', '\t', ' ', 'export ', '﻿']

function file(random: Random): string {
    if (random.chance(0.2)) return random.string(pieces, 60)
    return Array.from({ length: random.int(8) }, () => {
        const reference = () => `\${${random.pick(names)}}`
        const value = Array.from({ length: random.int(4) }, () =>
            random.chance(0.4) ? `${random.chance(0.2) ? '\\' : ''}${reference()}` : random.string(pieces, 6),
        ).join('')
        const quote = random.pick(['', '"', "'", '`', '"'])
        return `${random.pick(['', 'export '])}${random.chance(0.8) ? random.pick(names) : random.string(ascii, 4)}=${quote}${value}${random.chance(0.9) ? quote : ''}`
    }).join(random.pick(['\n', '\r\n']))
}

describe('.env files', () => {
    test('any file reads, and expansion keeps its keys and gives text', async () => {
        await forAll(
            (random) => ({ text: file(random), higher: random.chance(0.5) ? { PORT: '9000', constructor: 'set' } : {} }),
            ({ text, higher }) => {
                const values = parseEnv(text) as Record<string, string>
                const expanded = interpolate(values, higher)
                assert.deepEqual(Object.keys(expanded), Object.keys(values))
                for (const [key, raw] of Object.entries(values)) {
                    const value = expanded[key]
                    assert.equal(typeof value, 'string', `${key} gave ${String(value)}`)
                    if (!raw.includes('${')) assert.equal(value, raw)
                    if (/^\\\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(raw)) assert.equal(value, raw.slice(1))
                }
                assert.deepEqual(Object.keys(Object.prototype), [])
            },
        )
    })
})
