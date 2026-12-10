import { abort } from 'mimarjs'
import { defineMiddleware } from 'mimarjs/http'

export const requireApiKey = defineMiddleware(
    (expected: string) => async (request, next) => {
        if (request.header('x-api-key') !== expected) abort(401, 'A valid X-Api-Key header is required.')
        const response = await next(request)
        return response.header('x-checked', 'api-key')
    },
    'requireApiKey',
)
