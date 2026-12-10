import { defineConfig } from 'mimarjs'

// Where Vite's development server writes its URL, and where the build goes.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show vite` prints the values in use, and `npx mimar docs vite` is the guide.
export default defineConfig('vite', (vite, env) => {
    // The file Vite's development server writes its URL into while it runs.
    vite.hotFile = env.string('VITE_HOT_FILE', 'public/hot')
    // The build's folder in public/.
    vite.buildDirectory = env.string('VITE_BUILD_DIRECTORY', 'build')
})
