import { Head, Link, useForm, usePage } from '@inertiajs/react'

interface User {
    id: number
    name: string
}

export default function Index({ users }: { users: User[] }) {
    const { flash } = usePage()
    const form = useForm({ name: '' })
    return (
        <main>
            <Head title="Users" />
            <h1>Users</h1>
            {flash.toast ? <p id="toast">{String(flash.toast)}</p> : null}
            <ul id="users">
                {users.map((user) => (
                    <li key={user.id}>
                        <Link href={`/users/${user.id}`}>{user.name}</Link>
                    </li>
                ))}
            </ul>
            <form
                onSubmit={(event) => {
                    event.preventDefault()
                    form.post('/users', { onSuccess: () => form.reset() })
                }}
            >
                <label>
                    Name
                    <input name="name" value={form.data.name} onChange={(event) => form.setData('name', event.target.value)} />
                </label>
                {form.errors.name ? <p id="name-error">{form.errors.name}</p> : null}
                <button type="submit">Add</button>
            </form>
            <Link href="/">Home</Link>
        </main>
    )
}
