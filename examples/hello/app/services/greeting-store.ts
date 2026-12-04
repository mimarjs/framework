import { abort } from 'mimar'

export interface Greeting {
    readonly id: number
    readonly name: string
    readonly message: string
    readonly createdAt: Temporal.Instant
}

/** Greetings kept in memory for the life of the application. A real application would use the database. */
export class GreetingStore {
    private readonly salutation: string
    private readonly capacity: number
    private readonly greetings = new Map<number, Greeting>()
    private nextId = 1

    constructor(salutation: string, capacity: number) {
        this.salutation = salutation
        this.capacity = capacity
    }

    all(): Greeting[] {
        return [...this.greetings.values()]
    }

    find(id: number): Greeting | undefined {
        return this.greetings.get(id)
    }

    add(name: string, at: Temporal.Instant): Greeting {
        if (this.greetings.size >= this.capacity) abort(409, `The store holds at most ${this.capacity} greetings.`)
        const greeting = { id: this.nextId++, name, message: `${this.salutation}, ${name}!`, createdAt: at }
        this.greetings.set(greeting.id, greeting)
        return greeting
    }

    remove(id: number): boolean {
        return this.greetings.delete(id)
    }
}
