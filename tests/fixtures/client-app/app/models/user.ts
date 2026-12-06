import { column, Model } from 'mimarjs/model'

export class User extends Model('client_users', {
    id: column.id(),
    name: column.string(),
    email: column.string(),
    password: column.password(),
    createdAt: column.timestamp(),
}) {}
