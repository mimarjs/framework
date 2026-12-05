#!/usr/bin/env node
// The `mimar` command. It only finds the application's main.ts and runs it with the remaining arguments;
// everything else (boot, commands, the server) happens inside the application.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
let root = process.cwd()

const appFlag = args.findIndex((arg) => arg === '--app' || arg.startsWith('--app='))
if (appFlag !== -1) {
    const flag = args[appFlag]
    const value = flag.includes('=') ? flag.slice('--app='.length) : args[appFlag + 1]
    if (!value) {
        console.error('The --app flag needs a directory: mimar --app ./my-app <command>')
        process.exit(2)
    }
    root = resolve(value)
    args.splice(appFlag, flag.includes('=') ? 1 : 2)
}

const main = resolve(root, 'main.ts')
if (!existsSync(main)) {
    console.error(`There is no Mimar application in ${root} (main.ts was not found).`)
    console.error('Create one with: npx create-mimar@latest my-app')
    process.exit(1)
}

process.chdir(root)
process.argv = [process.argv[0], main, ...args]
await import(pathToFileURL(main).href)
