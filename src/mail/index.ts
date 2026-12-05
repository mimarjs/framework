export {
    type AddressInput,
    checkAddress,
    InvalidAddressError,
    type MailAddress,
    type Recipients,
} from './address.ts'
export { ResetPasswordMail, VerifyEmailMail } from './auth.ts'
export { button, divider, type MailContent, mailLayout, panel, subcopy, table } from './components.ts'
export { MailFake, SentMail } from './fake.ts'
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
    MailManager,
    type MailManagerOptions,
    type MailSendEvent,
    mailSendChannel,
    PendingMail,
    type SentMessage,
} from './manager.ts'
export { htmlToText } from './text.ts'
export {
    ArrayTransport,
    type BuiltMessage,
    LogTransport,
    type MailTransport,
    type MailTransportContext,
    MailTransportError,
    type MailTransportFactory,
} from './transport.ts'
