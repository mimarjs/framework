import { Head } from '@inertiajs/react'

export default function ErrorPage({ status, message }: { status: number; message: string }) {
    return (
        <main>
            <Head title={String(status)} />
            <h1>{status}</h1>
            <p>{message}</p>
        </main>
    )
}
