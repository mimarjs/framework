import { defineFeature, lottery } from 'mimarjs/feature'

/** One colour for the whole application, drawn once. */
export const checkoutButton = defineFeature('checkout-button', (): 'blue' | 'green' => (lottery(1, 2) ? 'blue' : 'green'))
