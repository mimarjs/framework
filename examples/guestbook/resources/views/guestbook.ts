import { route } from 'mimar/routing'
import { csrfField, errors, type Html, html, old } from 'mimar/view'
import * as guestbook from 'app/http/handlers/guestbook'
import type { Entry } from 'app/services/guestbook'
import { layout } from './layout.ts'

/** The attributes every field shares: its name, and whether the last submission got it wrong. */
function field(name: string) {
    return {
        id: name,
        name,
        'aria-invalid': errors.has(name) ? 'true' : false,
        'aria-describedby': errors.has(name) ? `${name}-error` : false,
    }
}

function error(name: string): Html | null {
    const message = errors.first(name)
    return message === null ? null : html`<p class="error" id="${name}-error">${message}</p>`
}

function entry(item: Entry): Html {
    return html`<li>
        ${item.photo === null ? null : html`<img src="${route(guestbook.photo, { entry: item.id })}" alt="" width="64" height="64">`}
        <strong>${item.name}</strong>
        <time datetime="${item.signedAt.toString()}">${item.signedAt.toString({ smallestUnit: 'minute' })}</time>
        <p>${item.message}</p>
    </li>`
}

export function index(entries: readonly Entry[], status: string | undefined): Html {
    return layout(html`<h1>Guestbook</h1>
        ${status === undefined ? null : html`<p class="status" role="status">${status}</p>`}
        <form method="post" action="${route(guestbook.store)}" enctype="multipart/form-data" novalidate>
            ${csrfField()}
            <label for="name">Your name</label>
            <input ${field('name')} value="${old('name', '')}" maxlength="80" required>
            ${error('name')}
            <label for="message">Message</label>
            <textarea ${field('message')} rows="4" required>${old('message', '')}</textarea>
            ${error('message')}
            <label for="photo">A photo (optional)</label>
            <input ${field('photo')} type="file" accept="image/*">
            ${error('photo')}
            <button>Sign</button>
        </form>
        ${entries.length === 0 ? html`<p>No one has signed yet.</p>` : html`<ol>${entries.map(entry)}</ol>`}`)
}
