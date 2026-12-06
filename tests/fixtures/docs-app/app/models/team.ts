import { column, Model } from 'mimarjs/model'

/** The team the feature flags guide checks features for. */
export class Team extends Model('teams', {
    id: column.id(),
    name: column.string(),
    seats: column.integer(),
    ...column.timestamps(),
}) {}
