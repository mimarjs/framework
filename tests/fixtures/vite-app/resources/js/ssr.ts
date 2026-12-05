import { home } from 'app/resources/js/pages/home.ts'

export function render(): string {
    return home()
}

/** Renders a page object, as the server-rendering entry does. */
export default function renderPage(page: { component: string }): { head: string[]; body: string } {
    if (page.component === 'Broken') throw new ReferenceError('window is not defined')
    return { head: ['<title data-inertia="">Home</title>'], body: `<div data-server-rendered="true" id="app">${home()}</div>` }
}
