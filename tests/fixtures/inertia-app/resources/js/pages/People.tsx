import { InfiniteScroll } from '@inertiajs/react'

export default function People({ people }: { people: { data: { id: number; name: string }[] } }) {
    return (
        <main>
            <h1>People</h1>
            <InfiniteScroll data="people">
                {people.data.map((person) => (
                    <div key={person.id} className="person" style={{ height: 120 }}>
                        {person.name}
                    </div>
                ))}
            </InfiniteScroll>
        </main>
    )
}
