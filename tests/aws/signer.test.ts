// The SigV4 signer against AWS's published test suite (tests/fixtures/aws/sigv4-suite.json): for every case, the
// canonical request, the string to sign and the signature match AWS's.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { amzDate, awsEncode, presignAwsUrl, signAwsRequest, signingKey } from '../../src/aws/index.ts'

interface SuiteCase {
    name: string
    context: {
        credentials: { access_key_id: string; secret_access_key: string; token?: string }
        region: string
        service: string
        timestamp: string
        normalize: boolean
        sign_body: boolean
        omit_session_token?: boolean
    }
    request: string
    canonicalRequest: string
    stringToSign: string
    signature: string
}

const suite = JSON.parse(readFileSync(new URL('../fixtures/aws/sigv4-suite.json', import.meta.url), 'utf8')) as { cases: SuiteCase[] }

/** Reads a request.txt: the request line, headers (an indented line continues the one before), a blank line, the body. */
function parse(text: string) {
    const [head = '', ...rest] = text.split('\n\n')
    const [line = '', ...headerLines] = head.split('\n')
    const [method = '', ...target] = line.split(' ')
    const path = target.slice(0, -1).join(' ')
    const headers: Record<string, string[]> = {}
    let last: string[] | null = null
    for (const headerLine of headerLines.filter((text) => text !== '')) {
        if (/^\s/.test(headerLine) && last !== null) {
            last[last.length - 1] += `\n${headerLine}`
            continue
        }
        const at = headerLine.indexOf(':')
        const name = headerLine.slice(0, at)
        const existing = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase())
        last = headers[existing ?? name] ??= []
        last.push(headerLine.slice(at + 1))
    }
    const host = Object.entries(headers).find(([name]) => name.toLowerCase() === 'host')![1][0]!
    return { method, url: `https://${host}${path}`, headers, body: rest.join('\n\n') }
}

describe('SigV4', () => {
    for (const item of suite.cases) {
        test(item.name, () => {
            const { method, url, headers, body } = parse(item.request)
            const { credentials } = item.context
            const signed = signAwsRequest(
                { method, url, headers, ...(body === '' ? {} : { body }) },
                {
                    region: item.context.region,
                    service: item.context.service,
                    credentials: {
                        accessKeyId: credentials.access_key_id,
                        secretAccessKey: credentials.secret_access_key,
                        sessionToken: item.context.omit_session_token === true ? null : (credentials.token ?? null),
                    },
                    at: Temporal.Instant.from(item.context.timestamp),
                    signBody: item.context.sign_body,
                    normalizePath: item.context.normalize,
                },
            )
            assert.equal(signed.canonicalRequest, item.canonicalRequest)
            assert.equal(signed.stringToSign, item.stringToSign)
            assert.equal(signed.signature, item.signature)
            assert.match(signed.headers.authorization!, new RegExp(`Signature=${item.signature}$`))
            assert.equal(signed.headers['x-amz-date'], '20150830T123600Z')
            assert.equal(
                Object.keys(signed.headers).some((name) => name.toLowerCase() === 'host'),
                false,
                'fetch sets the host itself',
            )
        })
    }

    test("the signing key matches the one AWS's guide derives", () => {
        const key = signingKey('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', '20150830', 'us-east-1', 'iam')
        assert.equal(key.toString('hex'), 'c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9')
    })

    test('amzDate() and awsEncode()', () => {
        assert.equal(amzDate(Temporal.Instant.from('2026-01-02T03:04:05.678Z')), '20260102T030405Z')
        assert.equal(awsEncode('a b+c/ሴ~'), 'a%20b%2Bc%2F%E1%88%B4~')
    })

    test("a presigned URL matches the example in S3's guide to query-string authentication", () => {
        const url = presignAwsUrl(
            { method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt' },
            {
                region: 'us-east-1',
                service: 's3',
                credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
                at: Temporal.Instant.from('2013-05-24T00:00:00Z'),
                expires: 86400,
                normalizePath: false,
            },
        )
        assert.equal(
            url,
            'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
        )
    })
})
