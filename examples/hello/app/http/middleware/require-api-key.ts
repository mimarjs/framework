import { abort, config } from 'mimar'
import { defineMiddleware } from 'mimar/http'
import { greetings } from 'app/config/greetings'

/** Lets a request through only when it carries the configured key in X-Api-Key. */
export const requireApiKey = defineMiddleware(
    () => async (request, next) => {
        if (request.header('x-api-key') !== config(greetings).apiKey) abort(401, 'A valid X-Api-Key header is required.')
        return next(request)
    },
    'requireApiKey',
)
