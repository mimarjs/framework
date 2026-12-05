// What Inertia's Vite plugin makes of the page entry for a production server build: the render function, handed to
// `createServer()`, which would start an HTTP server for it, and exported for the development server.
import createServer from '@inertiajs/react/server'

const renderPage = async (page: { component: string }) => ({ head: [], body: `<div id="app">${page.component}</div>` })

createServer(renderPage)

export default renderPage
