// The policy proofs: abilities are references, their subjects are checked, `before` is not an ability, and an ability
// that accepts a guest must say so with allowGuests(). Also: only an authorized input can be validated.
import { allow, allowGuests, authorize, can, definePolicy, deny, denyAsNotFound } from 'mimarjs/auth'
import type { HttpRequest } from 'mimarjs/http'
import { anyone, input, v } from 'mimarjs/validation'
import { assertType } from '../../src/support/index.ts'
import type { User } from './fixture.ts'

declare class Post {
    readonly id: number
    readonly userId: number
    isPublished(): boolean
}
declare class Comment {
    readonly postId: number
}
declare class Tag {
    readonly name: string
}
declare const post: Post
declare const comment: Comment
declare const tag: Tag
declare const request: HttpRequest

const PostPolicy = definePolicy({
    before(user: User, ability: string) {
        if (user.email === 'admin@example.com' && ability !== 'forceDelete') return true
    },
    view: allowGuests((user, post: Post) => post.isPublished() || user?.id === post.userId),
    create: (user: User) => user.emailVerifiedAt !== null,
    update: (user: User, post: Post) => user.id === post.userId || denyAsNotFound(),
    delete: (user: User, post: Post) => (user.id === post.userId ? allow() : deny('Only the author can delete a post.')),
    moderate: (user: User, post: Post, comment: Comment) => user.id === post.userId && comment.postId === post.id,
    publish: async (user: User, post: Post) => user.id === post.userId,
})

export async function proofs() {
    // The ability is a reference, and its subjects are checked.
    await authorize(PostPolicy.update, post)
    await authorize(PostPolicy.create)
    await authorize(PostPolicy.moderate, post, comment)
    await authorize(PostPolicy.view, post) // wrapped, so guests reach it
    await authorize(PostPolicy.publish, post) // async abilities too
    assertType<boolean>(await can(PostPolicy.delete, post))
    // @ts-expect-error — update needs the post
    await authorize(PostPolicy.update)
    // @ts-expect-error — a Tag is not a Post
    await authorize(PostPolicy.update, tag)
    // @ts-expect-error — the subjects are in the wrong order
    await authorize(PostPolicy.moderate, comment, post)
    // @ts-expect-error — no such ability on the policy
    await authorize(PostPolicy.archive, post)
    // @ts-expect-error — `before` is not an ability
    await authorize(PostPolicy.before)
    // @ts-expect-error — abilities are passed by reference, never by name
    await authorize('update', post)
    // @ts-expect-error — can() checks the subjects too
    await can(PostPolicy.update, tag)

    // An ability that accepts a guest but is not wrapped is rejected at the call site.
    const viewDraft = (user: User | null, subject: Post) => user?.id === subject.userId
    // @ts-expect-error — wrap it in allowGuests(...)
    await authorize(viewDraft, post)
    // @ts-expect-error — and for can() too
    await can(viewDraft, post)
    await authorize(allowGuests(viewDraft), post)

    // A lone function is accepted for a check used once.
    await authorize((user: User) => user.id === 1)

    // Inputs authorize with abilities; an input without authorization cannot be validated.
    const StorePost = input({ title: v.string().required() }).authorize(() => can(PostPolicy.create))
    assertType<{ title: string }>(await request.validate(StorePost))
    await request.validate(input({ title: v.string() }).authorize(() => deny('Not today.')))
    await request.validate(input({ title: v.string() }).authorize(anyone))
    // @ts-expect-error — no authorization decision, so it does not type-check
    await request.validate(input({ title: v.string() }))
    // @ts-expect-error — an authorizer answers; it does not just run
    input({ title: v.string() }).authorize(async () => {
        await authorize(PostPolicy.create)
    })
}

// @ts-expect-error — every key of a policy is an ability
definePolicy({ update: 'yes' })
// @ts-expect-error — an ability returns true, false or a decision
definePolicy({ update: (user: User) => user.email })
