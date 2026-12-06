import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { belongsTo, column, Model } from 'mimarjs/model'
import { User } from 'app/models/user'

function digest(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

export class ApiToken extends Model('api_tokens', {
    id: column.id(),
    userId: column.foreignId(),
    name: column.string(),
    prefix: column.string(),
    hash: column.string().hidden(),
    abilities: column.json<string[]>(),
    lastUsedAt: column.timestamp().nullable(),
    ...column.timestamps(),
}) {
    override relations() {
        return { user: belongsTo(() => User, { foreignKey: 'userId' }) }
    }

    /** A new token for `user`, which may do `abilities` (`*`: anything): the row, and the token itself, shown once. */
    static async issue(user: User, name: string, abilities: string[] = ['*']): Promise<{ token: ApiToken; plain: string }> {
        const prefix = randomBytes(6).toString('hex')
        const plain = `${prefix}.${randomBytes(32).toString('base64url')}`
        const token = await ApiToken.create({ userId: user.id, name, prefix, hash: digest(plain), abilities })
        return { token, plain }
    }

    /** The token, with its user, or null for an unknown or altered one. */
    static async findByPlainToken(plain: string) {
        const prefix = plain.split('.')[0] ?? ''
        if (!/^[0-9a-f]{12}$/.test(prefix)) return null
        const token = await ApiToken.query().with('user').where('prefix', prefix).first()
        if (token === null) return null
        return timingSafeEqual(Buffer.from(token.hash), Buffer.from(digest(plain))) ? token : null
    }

    can(ability: string): boolean {
        return this.abilities.includes('*') || this.abilities.includes(ability)
    }
}
