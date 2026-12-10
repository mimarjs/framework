import { defineConfig } from 'mimarjs'

// The disks files are kept on, and the one `storage` uses.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show storage` prints the values in use, and `npx mimar docs storage` is the guide.
export default defineConfig('storage', (storage, env) => {
    storage.default = env.string('FILESYSTEM_DISK', 'local')

    // A local disk's files over HTTP: public serves them to anyone at the disk's URL, signed only through temporary
    // URLs, and false never.
    storage.disks.local = { driver: 'local', root: 'storage/app/private', serve: 'signed' }
    storage.disks.public = {
        driver: 'local',
        root: 'storage/app/public',
        url: `${env.string('APP_URL', 'http://localhost:8000').replace(/\/+$/, '')}/storage`,
        serve: 'public',
    }
    storage.disks.s3 = {
        driver: 's3',
        key: env.string('AWS_ACCESS_KEY_ID') || null,
        secret: env.string('AWS_SECRET_ACCESS_KEY') || null,
        token: env.string('AWS_SESSION_TOKEN') || null,
        region: env.string('AWS_DEFAULT_REGION', 'us-east-1'),
        bucket: env.string('AWS_BUCKET') || null,
        url: env.string('AWS_URL') || null,
        endpoint: env.string('AWS_ENDPOINT') || null,
        usePathStyleEndpoint: env.boolean('AWS_USE_PATH_STYLE_ENDPOINT', false),
        serve: false,
    }

    // A disk of its own for uploads, used with storage.disk('uploads'):
    // storage.disks.uploads = { driver: 'local', root: 'storage/app/uploads', serve: 'signed' }
})
