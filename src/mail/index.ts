export {
    type AddressInput,
    checkAddress,
    InvalidAddressError,
    type MailAddress,
    type Recipients,
} from './address.ts'
export {
    type Attachment,
    AttachmentError,
    type AttachmentOptions,
    type AttachmentSource,
    attach,
    type Embed,
    type MailViewContext,
} from './attachment.ts'
export { ResetPasswordMail, VerifyEmailMail } from './auth.ts'
export { button, divider, type MailContent, mailLayout, panel, subcopy, table } from './components.ts'
export { type FailoverMailer, FailoverTransport } from './failover.ts'
export { MailFake, QueuedMail, SentMail } from './fake.ts'
export {
    defineMail,
    isMail,
    type Mail,
    type Mailable,
    type MailData,
    type MailDefinition,
    type RenderedMail,
} from './mail.ts'
export {
    mail,
    type MailEnvelope,
    MailManager,
    type MailManagerOptions,
    type MailSendEvent,
    mailSendChannel,
    PendingMail,
    type SentMessage,
} from './manager.ts'
export { composeMime, MailHeaderError } from './mime.ts'
export { ResendTransport, type ResendOptions } from './resend.ts'
export { type SesOptions, SesTransport } from './ses.ts'
export { type SmtpOptions, SmtpSetupError, SmtpTransport } from './smtp.ts'
export { htmlToText } from './text.ts'
export {
    ArrayTransport,
    type BuiltMessage,
    LogTransport,
    type MailAttachment,
    type MailTransport,
    type MailTransportContext,
    MailTransportError,
    type MailTransportFactory,
} from './transport.ts'
