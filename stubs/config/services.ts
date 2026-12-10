import { defineConfig } from 'mimarjs'

// The OAuth clients social login signs users in with.
//
// Each setting is read from the environment variable it names, with its default after it. Change a default here, or
// set a value in code, such as one no variable can hold; a setting this file leaves out keeps the framework's value.
// `npx mimar config:show services` prints the values in use, and `npx mimar docs socialite` is the guide.
export default defineConfig('services', (services, env) => {
    // A provider is off until its client ID is set. A redirect left unset is /auth/<provider>/callback.
    services.github = {
        clientId: env.string('GITHUB_CLIENT_ID') || null,
        clientSecret: env.string('GITHUB_CLIENT_SECRET') || null,
        redirect: env.string('GITHUB_REDIRECT_URI') || null,
    }
    services.google = {
        clientId: env.string('GOOGLE_CLIENT_ID') || null,
        clientSecret: env.string('GOOGLE_CLIENT_SECRET') || null,
        redirect: env.string('GOOGLE_REDIRECT_URI') || null,
    }
    services.microsoft = {
        clientId: env.string('MICROSOFT_CLIENT_ID') || null,
        clientSecret: env.string('MICROSOFT_CLIENT_SECRET') || null,
        redirect: env.string('MICROSOFT_REDIRECT_URI') || null,
        tenant: env.string('MICROSOFT_TENANT') || 'common',
    }
    services.facebook = {
        clientId: env.string('FACEBOOK_CLIENT_ID') || null,
        clientSecret: env.string('FACEBOOK_CLIENT_SECRET') || null,
        redirect: env.string('FACEBOOK_REDIRECT_URI') || null,
    }
    services.x = {
        clientId: env.string('X_CLIENT_ID') || null,
        clientSecret: env.string('X_CLIENT_SECRET') || null,
        redirect: env.string('X_REDIRECT_URI') || null,
    }
    services['linkedin-openid'] = {
        clientId: env.string('LINKEDIN_OPENID_CLIENT_ID') || null,
        clientSecret: env.string('LINKEDIN_OPENID_CLIENT_SECRET') || null,
        redirect: env.string('LINKEDIN_OPENID_REDIRECT_URI') || null,
    }
    services.gitlab = {
        clientId: env.string('GITLAB_CLIENT_ID') || null,
        clientSecret: env.string('GITLAB_CLIENT_SECRET') || null,
        redirect: env.string('GITLAB_REDIRECT_URI') || null,
        host: env.string('GITLAB_HOST') || 'https://gitlab.com',
    }
    services.bitbucket = {
        clientId: env.string('BITBUCKET_CLIENT_ID') || null,
        clientSecret: env.string('BITBUCKET_CLIENT_SECRET') || null,
        redirect: env.string('BITBUCKET_REDIRECT_URI') || null,
    }
    services['slack-openid'] = {
        clientId: env.string('SLACK_OPENID_CLIENT_ID') || null,
        clientSecret: env.string('SLACK_OPENID_CLIENT_SECRET') || null,
        redirect: env.string('SLACK_OPENID_REDIRECT_URI') || null,
    }

    // The client of a provider added with app.socialite().extend('discord', …):
    // services.discord = {
    //     clientId: env.string('DISCORD_CLIENT_ID') ?? null,
    //     clientSecret: env.string('DISCORD_CLIENT_SECRET') ?? null,
    //     redirect: null,
    // }
})

// The application's own settings for other services, read from the environment once at startup. Read them with
// config(services).
export const services = defineConfig((_env) => ({
    // stripe: { key: env.required('STRIPE_KEY') },
}))
