import { config } from 'mimarjs'
import { arg, defineCommand } from 'mimarjs/console'
import { services } from '../../../config/services.ts'

export const greet = defineCommand({
    name: 'greet',
    description: 'Greets someone.',
    args: { name: arg.string('Who to greet.').default('world') },
    run({ args, io }) {
        io.line(`${config(services).greeting}, ${args.name}!`)
    },
})
