import { defineFeature } from 'mimarjs/feature'
import type { Team } from '../models/team.ts'

/** Decided for a team: every member sees the same. */
export const teamBilling = defineFeature('team-billing', (team: Team) => team.seats >= 50)
