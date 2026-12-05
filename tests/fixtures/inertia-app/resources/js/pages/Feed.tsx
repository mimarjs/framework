import { router } from '@inertiajs/react'

interface Item {
    id: number
    text: string
}

interface Props {
    posts: Item[]
    notices: Item[]
    conversation: { messages: Item[]; meta: { page: number } }
}

export default function Feed({ posts, notices, conversation }: Props) {
    const next = conversation.meta.page + 1
    return (
        <main>
            <ul id="posts">
                {posts.map((post) => (
                    <li key={post.id}>{post.text}</li>
                ))}
            </ul>
            <ul id="notices">
                {notices.map((notice) => (
                    <li key={notice.id}>{notice.text}</li>
                ))}
            </ul>
            <ul id="messages">
                {conversation.messages.map((message) => (
                    <li key={message.id}>{message.text}</li>
                ))}
            </ul>
            <p id="page">Page {conversation.meta.page}</p>
            <button type="button" onClick={() => router.reload({ only: ['posts', 'notices', 'conversation'], data: { page: next } })}>
                Load more
            </button>
            <button type="button" onClick={() => router.reload({ reset: ['posts', 'notices', 'conversation'], data: { page: 1 } })}>
                Start over
            </button>
        </main>
    )
}
