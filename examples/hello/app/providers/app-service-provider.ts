import { config, defineProvider } from 'mimar'
import { greetings } from 'app/config/greetings'
import { GreetingStore } from 'app/services/greeting-store'

export const AppServiceProvider = defineProvider({
    name: 'app',

    register(app) {
        app.singleton(GreetingStore, () => new GreetingStore(config(greetings).salutation, config(greetings).capacity))
    },
})
