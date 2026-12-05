import { router } from '@inertiajs/react'

export default function PartialReloads({ foo, bar, baz }: { foo: number; bar: number; baz: number }) {
    return (
        <main>
            <p id="foo">Foo is {foo}</p>
            <p id="bar">Bar is {bar}</p>
            <p id="baz">Baz is {baz}</p>
            <button type="button" onClick={() => router.reload({ data: { foo }, only: ['foo', 'bar'] })}>
                Only foo and bar
            </button>
            <button type="button" onClick={() => router.reload({ data: { foo }, except: ['foo', 'bar'] })}>
                Except foo and bar
            </button>
            <button type="button" onClick={() => router.reload({ data: { foo } })}>
                Update all
            </button>
        </main>
    )
}
