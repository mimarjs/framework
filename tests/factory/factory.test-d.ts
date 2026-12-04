// Type proofs for factories: a definition is checked against the model's create values (every required column, no
// unknown one, the parents' keys optional), and for/has/attach take only relationships of their kind.
import { type Factory, type FactoryValues, defineFactory } from '../../src/factory/index.ts'
import { belongsTo, belongsToMany, column, hasMany, Model } from '../../src/model/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'

class Team extends Model('teams', { id: column.id(), name: column.string() }) {}

class Member extends Model('members', {
    id: column.id(),
    teamId: column.foreignId(),
    mentorId: column.foreignId().nullable(),
    name: column.string(),
    role: column.enum(['owner', 'member']),
    bio: column.text().nullable(),
    ...column.timestamps(),
}) {
    override relations() {
        return {
            team: belongsTo(() => Team),
            mentor: belongsTo(() => Member),
            notes: hasMany(() => Note),
            badges: belongsToMany(() => Badge),
        }
    }
}

class Note extends Model('notes', { id: column.id(), memberId: column.foreignId(), body: column.text() }) {
    override relations() {
        return { member: belongsTo(() => Member) }
    }
}
class Badge extends Model('badges', { id: column.id(), label: column.string() }) {}

export function definitions() {
    const teams = defineFactory(Team, (fake) => ({ name: fake.company() }))
    // The parents' keys (teamId, mentorId) may be left out; the other required columns may not.
    const members = defineFactory(Member, (fake) => ({ name: fake.name(), role: 'member' }))
    assertTrue<Equal<typeof members, Factory<typeof Member>>>()
    defineFactory(Member, (fake) => ({ name: fake.name(), role: fake.pick(['owner', 'member'] as const), teamId: 1 }))
    assertTrue<
        Equal<keyof FactoryValues<typeof Member>, 'id' | 'teamId' | 'mentorId' | 'name' | 'role' | 'bio' | 'createdAt' | 'updatedAt'>
    >()
    assertTrue<Equal<FactoryValues<typeof Member>['teamId'], number | undefined>>()

    // @ts-expect-error -- a required column (role) is missing
    defineFactory(Member, (fake) => ({ name: fake.name() }))
    // @ts-expect-error -- a column the model does not have
    defineFactory(Team, (fake) => ({ name: fake.company(), slogan: fake.sentence() }))
    // @ts-expect-error -- a value of the wrong type for the column
    defineFactory(Team, (fake) => ({ name: fake.number(1, 9) }))
    // @ts-expect-error -- not one of the enum's values
    defineFactory(Member, (fake) => ({ name: fake.name(), role: 'admin' }))
    return teams
}

export async function using() {
    const teams = defineFactory(Team, (fake) => ({ name: fake.company() }))
    const members = defineFactory(Member, (fake) => ({ name: fake.name(), role: 'member' as const }))
    const notes = defineFactory(Note, (fake) => ({ body: fake.paragraph() }))
    const badges = defineFactory(Badge, (fake) => ({ label: fake.word() }))

    const one = await members.create()
    assertTrue<Equal<typeof one, Member>>()
    const many = await members.count(3).create({ role: 'owner' })
    assertTrue<Equal<typeof many, Member[]>>()
    const values = members.make()
    assertTrue<Equal<typeof values, FactoryValues<typeof Member>>>()
    const list = members.count(2).make()
    assertTrue<Equal<typeof list, FactoryValues<typeof Member>[]>>()

    const team = await teams.create()
    await members.for('team', team).for('mentor', members).has('notes', notes.count(2)).attach('badges', badges.count(2)).create()
    await members
        .attach('badges', [await badges.create()], { awardedBy: 'Ada' })
        .recycle(team)
        .create()
    await members
        .state((fake, index) => ({ name: `${fake.firstName()} ${index}` }))
        .sequence((index) => ({ bio: `#${index}` }))
        .create()

    // @ts-expect-error -- notes is a hasMany, not a belongsTo
    members.for('notes', notes)
    // @ts-expect-error -- the parent's factory is of another model
    members.for('team', members)
    // @ts-expect-error -- a parent factory makes one parent: no count()
    members.for('team', teams.count(2))
    // @ts-expect-error -- team is a belongsTo, not a hasMany
    members.has('team', teams)
    // @ts-expect-error -- badges takes Badge rows or a Badge factory
    members.attach('badges', notes)
    // @ts-expect-error -- an unknown column in the values given
    await members.create({ nickname: 'x' })
    // @ts-expect-error -- a state's values are the model's columns
    members.state({ role: 'admin' })
}
