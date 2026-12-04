// Type proofs for the test application's database helpers: the assertions take a model's columns (or any column of a
// table named by string), and app.create() returns a row, or rows after count().
import { defineFactory } from '../../src/factory/index.ts'
import { column, Model } from '../../src/model/index.ts'
import { assertTrue, type Equal } from '../../src/support/index.ts'
import type { TestApplication } from '../../src/testing/index.ts'

class Post extends Model('posts', {
    id: column.id(),
    title: column.string(),
    status: column.enum(['draft', 'published']),
    views: column.integer(),
}) {}

const posts = defineFactory(Post, (fake) => ({ title: fake.sentence(), status: 'draft', views: 0 }))

declare const app: TestApplication

void app.assertDatabaseHas(Post, { title: 'Hello', status: 'published' })
void app.assertDatabaseMissing(Post, { views: 3 })
void app.assertDatabaseHas('post_tag', { post_id: 1, tag_id: 2 })
void app.assertDatabaseCount(Post, 3)
void app.assertDatabaseEmpty('posts')
// @ts-expect-error titel is not a column of Post
void app.assertDatabaseHas(Post, { titel: 'Hello' })
// @ts-expect-error views is a number
void app.assertDatabaseMissing(Post, { views: 'three' })
// @ts-expect-error archived is not one of the status values
void app.assertDatabaseHas(Post, { status: 'archived' })

const one = app.create(posts)
const many = app.create(posts.count(2))
const more = app.createMany(posts, 3, { status: 'published' })
assertTrue<Equal<typeof one, Promise<Post>>>()
assertTrue<Equal<typeof many, Promise<Post[]>>>()
assertTrue<Equal<typeof more, Promise<Post[]>>>()
// @ts-expect-error the overrides are the model's columns
void app.createMany(posts, 3, { colour: 'red' })

const counted: Promise<number> = app.expectQueryCount(1, async () => 1)
void counted
