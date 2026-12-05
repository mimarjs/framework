// The mail components: table-based markup with inline styles, so mail clients show it without a CSS inliner. The
// layout puts the application's name above the message and a copyright line below it. An application with its own
// look writes its own layout function (resources/views/mail/) and uses it in place of mailLayout.
import { ConfigRepository } from '../config/index.ts'
import { currentScope } from '../scope/index.ts'
import { type Html, html } from '../view/index.ts'

const font = 'font-family: -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica, Arial, sans-serif;'

const buttonColors = Object.freeze({
    primary: '#2d3748',
    success: '#38a169',
    error: '#e53e3e',
})

/** A cell's content: text (escaped), a number, or markup. */
export type MailContent = string | number | Html | null | undefined | false

/** The application's name and URL (APP_NAME, APP_URL) and the current year, for the layout. */
function application(): { name: string; url: string; year: number } {
    const app = currentScope()?.app
    if (app === undefined) return { name: 'Mimar', url: '', year: Temporal.Now.zonedDateTimeISO('UTC').year }
    const { name, url } = app.resolve(ConfigRepository).framework.app
    return { name, url, year: app.clock.now().toZonedDateTimeISO(app.timeZone).year }
}

/**
 * The page around a message: the application's name, the body in a white card, a copyright line. `preheader` is the
 * line inboxes show next to the subject; it is hidden in the message and left out of the plain-text part.
 */
export function mailLayout(body: Html, options: { preheader?: string } = {}): Html {
    const app = application()
    const preheader =
        options.preheader === undefined
            ? ''
            : html`<div data-mimar-preheader style="display: none; max-height: 0; overflow: hidden; mso-hide: all;">${options.preheader}</div>`
    const name = app.url === '' ? app.name : html`<a href="${app.url}" style="color: #3d4852; text-decoration: none;">${app.name}</a>`
    return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
</head>
<body style="margin: 0; padding: 0; width: 100%; background-color: #f4f5f7;">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #f4f5f7;">
<tr><td align="center" style="padding: 32px 16px;">
<table role="presentation" width="570" cellpadding="0" cellspacing="0" style="width: 100%; max-width: 570px;">
<tr><td align="center" style="padding: 0 0 24px; ${font} font-size: 19px; font-weight: bold; color: #3d4852;">${name}</td></tr>
<tr><td style="background-color: #ffffff; border: 1px solid #e8e5ef; border-radius: 4px; padding: 32px; ${font} font-size: 16px; line-height: 1.5; color: #3d4852;">
${body}
</td></tr>
<tr><td align="center" style="padding: 24px 0 0; ${font} font-size: 12px; color: #b0adc5;">© ${app.year} ${app.name}. All rights reserved.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`
}

/** A call-to-action button: `button(url, 'Reset password')`. In the plain-text part: `Reset password (url)`. */
export function button(url: string, text: string, options: { color?: keyof typeof buttonColors } = {}): Html {
    const color = buttonColors[options.color ?? 'primary']
    const style = `display: inline-block; padding: 10px 18px; border-radius: 4px; background-color: ${color}; color: #ffffff; text-decoration: none; font-weight: bold; ${font}`
    return html`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0;"><tr><td align="center">
<a href="${url}" target="_blank" rel="noopener" style="${style}">${text}</a>
</td></tr></table>`
}

/** A highlighted block, for something the reader should not miss. */
export function panel(body: MailContent): Html {
    return html`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 16px 0; border-left: 4px solid #2d3748;">
<tr><td style="padding: 16px; background-color: #edf2f7; ${font} font-size: 16px; color: #3d4852;">${body}</td></tr>
</table>`
}

/** A data table. The first row is the header. In the plain-text part each row is a line, its cells joined by " | ". */
export function table(rows: readonly (readonly MailContent[])[]): Html {
    const [header, ...body] = rows
    const cell = 'padding: 8px 12px; border-bottom: 1px solid #e8e5ef; text-align: left;'
    return html`<table data-mimar-table width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0; border-collapse: collapse; ${font} font-size: 15px; color: #3d4852;">
${header === undefined ? '' : html`<thead><tr>${header.map((item) => html`<th style="${cell} font-weight: bold;">${item}</th>`)}</tr></thead>`}
<tbody>${body.map((row) => html`<tr>${row.map((item) => html`<td style="${cell}">${item}</td>`)}</tr>`)}</tbody>
</table>`
}

/** Small print under a rule: "If the button does not work, copy this link: …". */
export function subcopy(body: MailContent): Html {
    return html`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top: 24px; border-top: 1px solid #e8e5ef;">
<tr><td style="padding-top: 24px; ${font} font-size: 14px; line-height: 1.5; color: #718096;">${body}</td></tr>
</table>`
}

/** A horizontal rule. */
export function divider(): Html {
    return html`<hr style="border: none; border-top: 1px solid #e8e5ef; margin: 24px 0;">`
}
