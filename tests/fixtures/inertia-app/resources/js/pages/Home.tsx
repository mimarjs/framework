import { Head, Link } from '@inertiajs/react'

export default function Home({ greeting }: { greeting: string }) {
    return (
        <main>
            <Head title="Home" />
            <h1>{greeting}</h1>
            <Link href="/users">Users</Link>
        </main>
    )
}
