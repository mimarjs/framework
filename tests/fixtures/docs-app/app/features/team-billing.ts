import { defineFeature } from 'mimarjs/feature'
import type { Team } from 'app/models/team'

/** The feature flags guide's feature of a team. */
export const teamBilling = defineFeature('team-billing', (team: Team) => team.seats >= 50)
