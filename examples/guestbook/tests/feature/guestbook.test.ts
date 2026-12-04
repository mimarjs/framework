import assert from 'node:assert/strict'
import { generateKey } from 'mimar/crypt'
import { createTestApp, fakeFile } from 'mimar/testing'
import { app as application } from 'app/bootstrap/app'
import { test } from 'app/tests/setup'

const entry = { name: 'Ada', message: 'Lovely little site.' }

test('the page shows the form, with its CSRF token and head tags', async (app) => {
    const page = await app.get('/')
    page.assertOk()
    page.assertSee('<title>Sign the guestbook · Guestbook</title>')
    page.assertSee('<form method="post" action="/" enctype="multipart/form-data" novalidate>')
    page.assertSee(`<input type="hidden" name="_token" value="${(await app.session())._token}">`)
    page.assertSee('No one has signed yet.')
})

test('signing adds the entry and flashes a thank-you for the next page only', async (app) => {
    ;(await app.post('/', { form: entry })).assertRedirect('/').assertFlash('status', 'Thank you for signing!')
    const page = await app.get('/')
    page.assertSee('<p class="status" role="status">Thank you for signing!</p>')
    page.assertSee('<strong>Ada</strong>')
    page.assertSee('<p>Lovely little site.</p>')
    ;(await app.get('/')).assertDontSee('Thank you for signing!').assertSee('<strong>Ada</strong>')
})

test('bad input goes back to the form with each error under its field, and what was typed', async (app) => {
    await app.get('/')
    const response = await app.post('/', { form: { name: '', message: '<b' }, headers: { accept: 'text/html' } })
    response.assertRedirect('/').assertInvalid({ name: 'required', message: 'at least 3' })
    const page = await app.get('/')
    page.assertSee('<input id="name" name="name" aria-invalid="true" aria-describedby="name-error" value=""')
    page.assertSee('<p class="error" id="name-error">The name field is required.</p>')
    // the old input is escaped like any other value
    page.assertSee('required>&lt;b</textarea>')
    page.assertSee('No one has signed yet.')
})

test('a photo is kept and served from its entry; a file that is not an image is refused', async (app) => {
    ;(await app.post('/', { multipart: { ...entry, photo: fakeFile.image('me.png', 64, 64) } })).assertRedirect('/')
    ;(await app.get('/')).assertSee('<img src="/entries/1/photo" alt="" width="64" height="64">')
    ;(await app.get('/entries/1/photo')).assertOk().assertHeader('content-type', 'image/png')
    ;(await app.get('/entries/2/photo')).assertNotFound()

    const refused = await app.post('/', { multipart: { ...entry, photo: fakeFile.text('photo.png', 'not an image', 'image/png') } })
    refused.assertInvalid({ photo: 'image' })
    ;(await app.get('/')).assertSee('<strong>Ada</strong>').assertDontSee('<img src="/entries/2/photo"')
})

test('a post from another site is refused with the 419 page, and nothing is signed', async (app) => {
    const browser = app.withCsrf()
    await browser.get('/')
    const response = await browser.post('/', { form: entry, headers: { 'sec-fetch-site': 'cross-site', accept: 'text/html' } })
    response.assertStatus(419).assertSee('<h1>This page expired</h1>')
    ;(await browser.get('/')).assertSee('No one has signed yet.')
    // the same form, with the token the page gave, is accepted
    ;(await browser.post('/', { form: { ...entry, _token: await browser.csrfToken() } })).assertRedirect('/')
})

test('signing is limited to ten times a minute from one address', async (app) => {
    for (let index = 0; index < 10; index++) (await app.post('/', { form: entry })).assertRedirect('/')
    ;(await app.post('/', { form: entry })).assertTooManyRequests()
    ;(await app.withIp('10.0.0.9').post('/', { form: entry })).assertRedirect('/')
})

test('with file sessions, a visitor keeps their session when the application restarts', async () => {
    const env = { APP_KEY: generateKey(), SESSION_DRIVER: 'file', LOG_CHANNEL: 'null' }
    const before = await createTestApp(application, { env })
    await before.get('/')
    const failed = await before.post('/', { form: { name: 'Ada', message: '' } })
    failed.assertRedirect('/')
    const cookie = failed.cookies().find((item) => item.name === before.app.config.session.cookie)
    assert.ok(cookie, 'the response set the session cookie')
    await before.app.close()

    const after = await createTestApp(application, { env })
    const page = await after.withUnencryptedCookie(cookie.name, cookie.value).get('/')
    page.assertSee('The message field is required.')
    page.assertSee('value="Ada"')
    await after.app.close()
})
