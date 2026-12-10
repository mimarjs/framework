import { defineFactory } from 'mimarjs/factory'
import { User } from 'app/models/user'

export const users = defineFactory(User, (fake) => ({
    name: fake.name(),
    email: fake.unique.email(),
    password: fake.password(),
    emailVerifiedAt: fake.past('1 year'),
}))
