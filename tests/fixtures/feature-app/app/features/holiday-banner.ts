import { defineFeature } from 'mimarjs/feature'
import type { User } from '../../../../auth/fixture.ts'

/** Decided for guests too: they share one value. */
export const holidayBanner = defineFeature(
    'holiday-banner',
    (user: User | null) => user === null || !user.email.endsWith('@staff.example'),
    {
        guests: true,
    },
)
