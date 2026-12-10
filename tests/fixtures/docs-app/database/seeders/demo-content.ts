import { defineSeeder } from 'mimarjs/factory'
import { posts } from 'app/database/factories/post'
import { users } from 'app/database/factories/user'

export default defineSeeder('demo-content', async () => {
    const team = await users.count(5).create()
    await posts.recycle(team).count(50).create()
})
