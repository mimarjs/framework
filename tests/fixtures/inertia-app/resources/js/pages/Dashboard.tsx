import { Deferred } from '@inertiajs/react'

export default function Dashboard({ stats, activity }: { stats?: { visits: number }; activity?: string[] }) {
    return (
        <main>
            <h1>Dashboard</h1>
            <Deferred data="stats" fallback={<p>Loading stats</p>}>
                <p id="stats">{stats?.visits} visits</p>
            </Deferred>
            <Deferred data="activity" fallback={<p>Loading activity</p>}>
                <ul id="activity">
                    {activity?.map((item) => (
                        <li key={item}>{item}</li>
                    ))}
                </ul>
            </Deferred>
        </main>
    )
}
