import { json, type HttpRequest } from 'mimar/http'
import { input, v } from 'mimar/validation'

/** Forgot to say who may send it. */
export const StorePost = input({ title: v.string().required() })

export async function store(request: HttpRequest) {
    return json(await request.validate(StorePost as never))
}
