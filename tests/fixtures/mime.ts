// Reads a composed message back with postal-mime, a MIME parser written apart from the composer, into what the mail
// transport conformance suite compares.
import type { DeliveredMail } from 'mimarjs/testing/conformance'
import PostalMime, { type Address, type Email } from 'postal-mime'

function mailboxes(list: readonly Address[] | Address | undefined): { address: string; name: string }[] {
    const all = list === undefined ? [] : Array.isArray(list) ? list : [list as Address]
    return all.flatMap((item) =>
        'group' in item && item.group !== undefined
            ? item.group.map((member: { address?: string; name: string }) => ({ address: member.address ?? '', name: member.name }))
            : [{ address: item.address ?? '', name: item.name }],
    )
}

/** The parsed message and what the conformance suite compares. `envelope` is every address it was sent to. */
export async function readMime(raw: Uint8Array | string, envelope: readonly string[]): Promise<{ delivered: DeliveredMail; email: Email }> {
    const email = await PostalMime.parse(raw)
    const from = mailboxes(email.from)
    const to = mailboxes(email.to)
    const cc = mailboxes(email.cc)
    const names: Record<string, string> = {}
    for (const mailbox of [...from, ...to, ...cc]) if (mailbox.name !== '') names[mailbox.address.toLowerCase()] = mailbox.name
    const shown = new Set([...to, ...cc].map((mailbox) => mailbox.address.toLowerCase()))
    const delivered: DeliveredMail = {
        from: from[0]?.address ?? '',
        to: to.map((mailbox) => mailbox.address),
        cc: cc.map((mailbox) => mailbox.address),
        bcc: envelope.filter((address) => !shown.has(address.toLowerCase())),
        names,
        subject: email.subject ?? '',
        text: (email.text ?? '').replace(/\r\n/g, '\n'),
        html: email.html ?? '',
        attachments: email.attachments.map((file) => ({
            filename: file.filename ?? '',
            contentType: file.mimeType,
            content: typeof file.content === 'string' ? new TextEncoder().encode(file.content) : new Uint8Array(file.content),
            contentId: file.contentId === undefined ? null : file.contentId.replace(/^<|>$/g, ''),
        })),
    }
    return { delivered, email }
}
