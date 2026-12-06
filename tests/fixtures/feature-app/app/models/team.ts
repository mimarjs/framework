import { column, Model } from 'mimarjs/model'

export class Team extends Model('teams', {
    id: column.id(),
    name: column.string(),
    seats: column.integer(),
}) {}
