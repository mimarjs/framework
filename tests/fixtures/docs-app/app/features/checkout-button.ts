import { defineFeature, lottery } from 'mimarjs/feature'
import type { User } from 'app/models/user'

/** The feature flags guide's rich value: each user's checkout button color. */
export const checkoutButton = defineFeature('checkout-button', (_user: User): 'blue' | 'green' => (lottery(1, 2) ? 'blue' : 'green'))
