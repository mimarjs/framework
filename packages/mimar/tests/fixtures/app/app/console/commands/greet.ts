import { config } from 'mimar'
import { arg, defineCommand } from 'mimar/console'
import { services } from '../../../config/services.ts'

export const greet = defineCommand({
    name: 'greet',
    description: 'Greets someone.',
    args: { name: arg.string('Who to greet.').default('world') },
    run({ args, io }) {
        io.line(`${config(services).greeting}, ${args.name}!`)
    },
})
