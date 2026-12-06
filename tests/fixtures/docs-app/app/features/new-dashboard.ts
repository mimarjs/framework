import { defineFeature, lottery } from 'mimarjs/feature'
import type { User } from 'app/models/user'

/** The feature the feature flags guide rolls out: admins, then one user in ten. */
export const newDashboard = defineFeature('new-dashboard', (user: User) => user.isAdmin() || lottery(1, 10))
