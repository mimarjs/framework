// Copies the guides from the docs checkout into packages/mimar/docs, so the published package carries the guides of
// its own version. The release workflow runs it after checking out the docs branch for the release; run it locally
// before `npm pack` to see what would be published. packages/mimar/docs is git-ignored in this repository.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { docsCheckout, repositoryRoot, walk } from './lib.ts'

const root = repositoryRoot()
const fromFlag = process.argv.indexOf('--from')
const source = fromFlag !== -1 && process.argv[fromFlag + 1] ? process.argv[fromFlag + 1]! : docsCheckout(root)
if (!source || !existsSync(join(source, 'documentation.md'))) {
    console.error(
        `copy-docs: no docs checkout with a documentation.md at ${source ?? '../docs or ../mimarjs/docs'}. Pass --from <dir> or set MIMAR_DOCS_PATH.`,
    )
    process.exit(1)
}

const target = join(root, 'packages', 'mimar', 'docs')
rmSync(target, { recursive: true, force: true })
const guides = walk(source, (name) => name.endsWith('.md') && name !== 'README.md' && name !== 'CONTRIBUTING.md')
for (const guide of guides) {
    mkdirSync(dirname(join(target, guide)), { recursive: true })
    cpSync(join(source, guide), join(target, guide))
}
console.log(`copy-docs: copied ${guides.length} guide${guides.length === 1 ? '' : 's'} from ${source} to packages/mimar/docs`)
