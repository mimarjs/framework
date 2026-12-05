import { Head, Link } from '@inertiajs/react'

export default function Show({ user }: { user: { id: number; name: string } }) {
    return (
        <main>
            <Head title={user.name} />
            <h1>{user.name}</h1>
            <Link href="/users">All users</Link>
        </main>
    )
}
