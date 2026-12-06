import { column, Model } from 'mimarjs/model'

export class User extends Model('users', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    wantsEmail: column.boolean(),
}) {}
