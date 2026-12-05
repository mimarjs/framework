// The server-rendering entry: Inertia's createServer() around the page renderer. The mimar Vite plugin makes it hand
// back the render function instead of starting a server, and the default export is what the application calls.
import { createInertiaApp } from '@inertiajs/react'
import createServer from '@inertiajs/react/server'
import type { ComponentType } from 'react'
import { renderToString } from 'react-dom/server'

const pages = import.meta.glob<{ default: ComponentType }>('./pages/**/*.tsx', { eager: true })

export default createServer((page) =>
    createInertiaApp({
        page,
        render: renderToString,
        resolve: (name) => {
            const found = pages[`./pages/${name}.tsx`]
            if (found === undefined) throw new Error(`There is no page ${name}.`)
            return found
        },
        setup: ({ App, props }) => <App {...props} />,
    }),
)
