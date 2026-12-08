// The TLS modes of the PostgreSQL and MySQL drivers, against a server on this machine that offers TLS with a
// certificate for another host name, issued by an authority the process trusts. No database is needed: the server
// answers only the first step of each protocol, and records whether the client sent anything over TLS.
import assert from 'node:assert/strict'
import { createServer, type Server, type Socket } from 'node:net'
import { Duplex } from 'node:stream'
import tls from 'node:tls'
import { after, before, describe, test } from 'node:test'
import { DatabaseManager } from '../../src/db/manager.ts'
import { sql } from '../../src/db/sql.ts'

// Made for this test only, valid until 2126: an authority, and two certificates it issued, for other.invalid and for
// 127.0.0.1 (with subjectAltName=IP:127.0.0.1 in the last step):
//   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout ca-key.pem -out ca.pem -days 36500 \
//     -subj "/CN=Mimar test authority" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
//   openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout key.pem -out other.csr -subj "/CN=other.invalid"
//   openssl x509 -req -in other.csr -CA ca.pem -CAkey ca-key.pem -out certificate.pem -days 36500 -extfile <(printf \
//     "subjectAltName=DNS:other.invalid\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n")
const authority = `-----BEGIN CERTIFICATE-----
MIIBhDCCASqgAwIBAgIURowLbq/AfRkHcPDGQ4sKERDab/YwCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUTWltYXIgdGVzdCBhdXRob3JpdHkwIBcNMjYxMjA3MjE1NTIz
WhgPMjEyNjExMTMyMTU1MjNaMB8xHTAbBgNVBAMMFE1pbWFyIHRlc3QgYXV0aG9y
aXR5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE5TMStoeIuW1SEYDJ3egO6BXP
no9mVj/bPMGcBSjjYDDzXVfGuDl64dtuYAbiQ/Hq+y+c5HH+j+csB9nxbzYcD6NC
MEAwHQYDVR0OBBYEFJcmEltq78lPf3DJwxrAxWXugEDHMA8GA1UdEwEB/wQFMAMB
Af8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMCA0gAMEUCIQCalunAYR4KTRwJ
LbPF1sbLN3I9Xr2oF7zAfnc8CabXwgIgIjhRTuHP/dhtENRlu7A3PtSA/CEMow1j
rmK/MPvc6eE=
-----END CERTIFICATE-----
`
const otherHost = {
    cert: `-----BEGIN CERTIFICATE-----
MIIBhjCCAS2gAwIBAgIURvGgW/WpQUoGIQjJCA21ayqY6cswCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUTWltYXIgdGVzdCBhdXRob3JpdHkwIBcNMjYxMjA3MjE1NTIz
WhgPMjEyNjExMTMyMTU1MjNaMBgxFjAUBgNVBAMMDW90aGVyLmludmFsaWQwWTAT
BgcqhkjOPQIBBggqhkjOPQMBBwNCAASsACZFFHnLIoHeZskyk4kwsKgfIBnW8xl1
tLjMxrsAR4YVQE06pfKh9rYIcdjrPvlJXItpfX809Rnj01rXFjnKo0wwSjAYBgNV
HREEETAPgg1vdGhlci5pbnZhbGlkMAkGA1UdEwQCMAAwDgYDVR0PAQH/BAQDAgeA
MBMGA1UdJQQMMAoGCCsGAQUFBwMBMAoGCCqGSM49BAMCA0cAMEQCIB/luq3DpmL6
KT+rjIZjRghTIBGJt4fyKu7sL29mjJjGAiAAkUX1VSCSRCJl5yZmTG6O0vCPrC3w
4MfhLBqxj0n91w==
-----END CERTIFICATE-----
`,
    key: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgqrd1QZEdgXsW25jw
xBm87m/68dKCKvF4/vPOTamI8xKhRANCAASsACZFFHnLIoHeZskyk4kwsKgfIBnW
8xl1tLjMxrsAR4YVQE06pfKh9rYIcdjrPvlJXItpfX809Rnj01rXFjnK
-----END PRIVATE KEY-----
`,
}
const thisHost = {
    cert: `-----BEGIN CERTIFICATE-----
MIIBejCCASCgAwIBAgIURvGgW/WpQUoGIQjJCA21ayqY6cwwCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUTWltYXIgdGVzdCBhdXRob3JpdHkwIBcNMjYxMjA3MjE1NjQy
WhgPMjEyNjExMTMyMTU2NDJaMBQxEjAQBgNVBAMMCTEyNy4wLjAuMTBZMBMGByqG
SM49AgEGCCqGSM49AwEHA0IABBnVdYlpFPkPVhzhMbygCP6kig/sMSC/inMoS3Ln
KPI2IAA3fkTMajTXG71MscQ8h5WBaR79EEO5RfaUO4oIUKGjQzBBMA8GA1UdEQQI
MAaHBH8AAAEwCQYDVR0TBAIwADAOBgNVHQ8BAf8EBAMCB4AwEwYDVR0lBAwwCgYI
KwYBBQUHAwEwCgYIKoZIzj0EAwIDSAAwRQIhANyKPEFh2T3WmzxsV9/HVPt0st8C
2weQ6Qt99GAbW8a0AiAeqWB3RXE+pMXTIOWlSV17eagv6+Oj0FzgBWyLsoOI6A==
-----END CERTIFICATE-----
`,
    key: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgOJrIjYSQytdwZbfD
kB7GjdJmILWj6WXIXZQ8NvtI1n6hRANCAAQZ1XWJaRT5D1Yc4TG8oAj+pIoP7DEg
v4pzKEty5yjyNiAAN35EzGo01xu9TLHEPIeVgWke/RBDuUX2lDuKCFCh
-----END PRIVATE KEY-----
`,
}

type Identity = typeof otherHost

/** A packet of the MySQL protocol: three bytes of length, the sequence number, the payload. */
function mysqlPacket(sequence: number, payload: Buffer): Buffer {
    const header = Buffer.alloc(4)
    header.writeUIntLE(payload.length, 0, 3)
    header[3] = sequence
    return Buffer.concat([header, payload])
}

/** A MySQL server's first packet, offering TLS (protocol 4.1, secure connection, plugin auth). */
function mysqlGreeting(): Buffer {
    const capabilities = 0x1 | 0x8 | 0x200 | 0x800 | 0x2000 | 0x8000 | 0x80000
    const fixed = Buffer.alloc(4 + 8 + 1 + 2 + 1 + 2 + 2 + 1 + 10)
    let offset = fixed.writeUInt32LE(1, 0)
    offset += 8 // the first part of the scramble
    offset += 1
    offset = fixed.writeUInt16LE(capabilities & 0xffff, offset)
    offset = fixed.writeUInt8(0xff, offset)
    offset = fixed.writeUInt16LE(0x2, offset)
    offset = fixed.writeUInt16LE(capabilities >>> 16, offset)
    fixed.writeUInt8(21, offset)
    const payload = Buffer.concat([
        Buffer.from([0x0a]),
        Buffer.from('8.4.0\0'),
        fixed,
        Buffer.alloc(13), // the rest of the scramble
        Buffer.from('mysql_native_password\0'),
    ])
    return mysqlPacket(0, payload)
}

/**
 * A server that starts the protocol of `kind` and switches to TLS with `identity` when the client asks for it. `sent`
 * turns true when the client sends anything over TLS: its sign-in, with the password.
 */
async function server(kind: 'pgsql' | 'mysql', identity: Identity) {
    const state = { sent: false }
    const sockets = new Set<Socket>()
    const secureContext = tls.createSecureContext(identity)
    const listener: Server = createServer((socket) => {
        sockets.add(socket)
        socket.on('error', () => {})
        // The client's request for TLS: MySQL's 32-byte packet after the greeting, PostgreSQL's 8-byte SSLRequest.
        const requestLength = kind === 'mysql' ? 36 : 8
        let buffered = Buffer.alloc(0)
        const onData = (chunk: Buffer) => {
            buffered = Buffer.concat([buffered, chunk])
            if (buffered.length < requestLength) return
            socket.off('data', onData)
            if (kind === 'pgsql') socket.write('S')
            // The rest of the chunk may already be the start of the TLS handshake: the wire hands it over first.
            const wire = new Duplex({
                read() {},
                write(data, _encoding, callback) {
                    socket.write(data, callback)
                },
            })
            wire.push(buffered.subarray(requestLength))
            socket.on('data', (data: Buffer) => wire.push(data))
            socket.on('end', () => wire.push(null))
            const secure = new tls.TLSSocket(wire, { isServer: true, secureContext })
            secure.on('error', () => socket.destroy())
            secure.on('data', () => {
                state.sent = true
                socket.destroy()
            })
        }
        socket.on('data', onData)
        if (kind === 'mysql') socket.write(mysqlGreeting())
    })
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
    const port = (listener.address() as { port: number }).port
    return {
        state,
        port,
        close: async () => {
            for (const socket of sockets) socket.destroy()
            await new Promise<void>((resolve) => listener.close(() => resolve()))
        },
    }
}

/** Connects to 127.0.0.1 with `mode`, the server showing `identity`; resolves with whether the client signed in. */
async function attempt(kind: 'pgsql' | 'mysql', mode: string, identity: Identity): Promise<boolean> {
    const fake = await server(kind, identity)
    const scheme = kind === 'pgsql' ? 'postgres' : 'mysql'
    const manager = new DatabaseManager({
        config: {
            default: 'remote',
            connections: { remote: { url: `${scheme}://mimar:secret@127.0.0.1:${fake.port}/shop?sslmode=${mode}`, poolMax: 1 } },
        },
        basePath: '/',
    })
    try {
        await assert.rejects(manager.connection().run(sql`select 1`))
        return fake.state.sent
    } finally {
        await manager.close()
        await fake.close()
    }
}

describe('database TLS', () => {
    let trusted: string[] = []

    before(() => {
        trusted = tls.getCACertificates('default')
        tls.setDefaultCACertificates([...trusted, authority])
    })

    after(() => {
        tls.setDefaultCACertificates(trusted)
    })

    for (const kind of ['pgsql', 'mysql'] as const) {
        test(`${kind}: verify-full refuses a certificate for another host before signing in`, async () => {
            assert.equal(await attempt(kind, 'verify-full', otherHost), false)
            assert.equal(await attempt(kind, 'verify-full', thisHost), true)
        })

        test(`${kind}: require accepts a certificate for any host, so it does not stop someone on the network path`, async () => {
            assert.equal(await attempt(kind, 'require', otherHost), true)
        })
    }
})
