// feature:purge: removes stored feature values, so the features are decided again, or so a removed feature leaves
// nothing behind.
import { arg, defineCommand, flag } from '../console/index.ts'
import { FeatureManager } from '../feature/index.ts'
import { currentApplication } from '../scope/index.ts'

const purge = defineCommand({
    name: 'feature:purge',
    description: 'Remove the stored values of features, so each scope is decided again. Without names, every feature.',
    args: { features: arg.string('The features, by the names they are stored under: new-dashboard.').optional().variadic() },
    flags: {
        except: flag.string('A feature to keep. Give it once for each.').repeatable(),
        'except-defined': flag.boolean('Keep the features the application still defines: remove only those taken out of the code.'),
    },
    async run({ args, flags, io }) {
        const features = currentApplication('feature:purge').resolve(FeatureManager)
        const except = [...flags.except, ...(flags['except-defined'] ? features.defined().map((feature) => feature.name) : [])]
        const only = args.features.length > 0 ? args.features : undefined
        const removed = await features.purge({ ...(only === undefined ? {} : { only }), ...(except.length > 0 ? { except } : {}) })
        const which = only === undefined ? (except.length > 0 ? 'the other features' : 'every feature') : only.join(', ')
        io.success(`Removed ${removed} stored ${removed === 1 ? 'value' : 'values'} of ${which}.`)
    },
})

export const featureCommands = Object.freeze([purge])
