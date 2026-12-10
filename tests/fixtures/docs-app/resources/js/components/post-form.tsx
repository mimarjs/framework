import type { ReactNode } from 'react'

/** Stands in for the tutorial's `resources/js/components/post-form.tsx`. */
export function PostForm(_props: {
    action: string
    method: 'post' | 'put'
    post?: { title: string; body: string; published: boolean } | undefined
    submit: string
}): ReactNode {
    return null
}
