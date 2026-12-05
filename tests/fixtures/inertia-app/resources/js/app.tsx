import { createInertiaApp } from '@inertiajs/react'
import type { ComponentType } from 'react'
import { createRoot } from 'react-dom/client'

const pages = import.meta.glob<{ default: ComponentType }>('./pages/**/*.tsx', { eager: true })

void createInertiaApp({
    resolve: (name) => {
        const page = pages[`./pages/${name}.tsx`]
        if (page === undefined) throw new Error(`There is no page ${name}.`)
        return page
    },
    setup({ el, App, props }) {
        createRoot(el).render(<App {...props} />)
    },
    progress: false,
})
