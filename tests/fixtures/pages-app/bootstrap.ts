import { Application, defineProvider } from 'mimarjs'

/** An application with its own error pages, translations and head defaults. Tests add routes to it. */
export const setup = Application.configure({ basePath: import.meta.dirname }).withProviders([
    defineProvider({
        name: 'head',
        register(app) {
            app.head().defaults({ titleTemplate: '%s · Fixture', og: { siteName: 'Fixture' } })
        },
    }),
])
