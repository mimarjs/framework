import { defineFeature, lottery } from 'mimarjs/feature'
import type { User } from '../../../../auth/fixture.ts'

/** For staff, and for one user in a hundred. */
export const newDashboard = defineFeature('new-dashboard', (user: User) => user.email.endsWith('@staff.example') || lottery(1, 100))
