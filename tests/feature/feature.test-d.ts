// The feature flag proofs: a feature's scope and value types come from its function, and one that always gives true or
// false is a boolean; a feature that takes no argument is the application's; unscoped checks take only the
// application's features and the signed-in user's (the `User` of tests/auth/fixture.ts); `for(scope)` takes only
// features of that scope; activate takes the feature's values and deactivate only features that can be false; `values`
// keys the values by name; requireFeature needs { for } for another scope.
import { defineFeature, type Feature, feature, type GlobalScope, lottery, requireFeature } from 'mimarjs/feature'
import { assertTrue, assertType, type Equal } from '../../src/support/index.ts'
import type { User } from '../auth/fixture.ts'
import type { Team } from '../fixtures/feature-app/app/models/team.ts'

declare const user: User
declare const team: Team
declare function findTeam(id: string): Promise<Team>

const newDashboard = defineFeature('new-dashboard', (user: User) => user.email.endsWith('@staff.example') || lottery(1, 100))
assertTrue<Equal<typeof newDashboard, Feature<'new-dashboard', User, boolean>>>()

const checkoutButton = defineFeature('checkout-button', (): 'blue' | 'green' => (lottery(1, 2) ? 'blue' : 'green'))
assertTrue<Equal<typeof checkoutButton, Feature<'checkout-button', GlobalScope, 'blue' | 'green'>>>()

const teamBilling = defineFeature('team-billing', (team: Team) => team.seats >= 50)
const plan = defineFeature('plan', async (team: Team): Promise<{ tier: string } | false> => (team.seats > 10 ? { tier: 'large' } : false))
assertTrue<Equal<typeof plan, Feature<'plan', Team, { tier: string } | false>>>()
const color = defineFeature('color', (_user: User): 'red' | 'green' | false => 'red')
// a feature that always gives false (or true) is a switch: boolean, so it can be turned either way
const newCheckout = defineFeature('new-checkout', () => false)
assertTrue<Equal<typeof newCheckout, Feature<'new-checkout', GlobalScope, boolean>>>()
const beta = defineFeature('beta', async (_user: User) => true)
assertTrue<Equal<typeof beta, Feature<'beta', User, boolean>>>()

// @ts-expect-error a feature's value is JSON data
defineFeature('date', () => new Date())
// @ts-expect-error deciding for guests needs a function that accepts null
defineFeature('guests', (_user: User) => true, { guests: true })
const banner = defineFeature('banner', (user: User | null) => user === null, { guests: true })

async function checks() {
    assertType<boolean>(await feature.active(newDashboard))
    assertType<boolean>(await feature.active(checkoutButton))
    assertType<boolean>(await feature.active(banner))
    const button = await feature.value(checkoutButton)
    assertTrue<Equal<typeof button, 'blue' | 'green'>>()
    const mine = await feature.value(color)
    assertTrue<Equal<typeof mine, 'red' | 'green' | false>>()
    // @ts-expect-error a team's feature is checked with feature.for(team)
    await feature.active(teamBilling)

    assertType<boolean>(await feature.for(team).active(teamBilling))
    const tier = await feature.for(team).value(plan)
    assertTrue<Equal<typeof tier, { tier: string } | false>>()
    // @ts-expect-error a user is not a team
    await feature.for(user).active(teamBilling)
    // @ts-expect-error a feature of the whole application has no scope
    await feature.for(user).value(checkoutButton)
    // @ts-expect-error null only for a feature that decides for guests
    await feature.for(null).active(newDashboard)
    await feature.for(null).active(banner)

    const flags = await feature.values([newDashboard, checkoutButton])
    assertTrue<Equal<typeof flags, { readonly 'new-dashboard': boolean; readonly 'checkout-button': 'blue' | 'green' }>>()
    const teams = await feature.for(team).values([teamBilling, plan])
    assertTrue<Equal<typeof teams, { readonly 'team-billing': boolean; readonly plan: { tier: string } | false }>>()

    await feature.for(user).activate(newDashboard)
    await feature.activate(checkoutButton, 'green')
    // @ts-expect-error a feature that cannot be true is activated with its value
    await feature.activate(checkoutButton)
    // @ts-expect-error and only with one of its values
    await feature.activate(checkoutButton, 'red')
    // @ts-expect-error checkout-button cannot be false, so it cannot be deactivated
    await feature.deactivate(checkoutButton)
    await feature.for(team).deactivate(plan)
    await feature.deactivate(color)
    await feature.activate(newCheckout)
    await feature.deactivate(newCheckout)
    await feature.deactivate(beta)
    await feature.activateForEveryone(teamBilling)
    await feature.activateForEveryone(checkoutButton, 'blue')
    await feature.deactivateForEveryone(newDashboard)
    await feature.purge([newDashboard, 'old-banner'])
}

requireFeature(newDashboard)
requireFeature(checkoutButton)
requireFeature(teamBilling, { for: (request) => findTeam(request.param('team')) })
// @ts-expect-error a team's feature needs { for } to find the team
requireFeature(teamBilling)
// @ts-expect-error { for } finds the feature's scope
requireFeature(teamBilling, { for: () => user })

export { checks }
