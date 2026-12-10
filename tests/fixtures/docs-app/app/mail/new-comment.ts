import { button, defineMail, mailLayout } from 'mimarjs/mail'
import { html } from 'mimarjs/view'

/** Tells a post's author that someone commented on it (the tutorial's mailable). */
export const NewComment = defineMail({
    name: 'comments.new',
    subject: (data: { postTitle: string; postUrl: string; commenter: string; excerpt: string }) => `New comment on “${data.postTitle}”`,
    view: (data) =>
        mailLayout(
            html`<h1>A new comment on “${data.postTitle}”</h1>
<p>${data.commenter} wrote:</p>
<blockquote>${data.excerpt}</blockquote>
${button(data.postUrl, 'Read it')}`,
        ),
})
