// Schema dumps: the database's structure, plus the rows of the migrations table, as one SQL file. `schema:dump` writes
// it; `migrate` loads it into an empty database and then runs only the migrations the dump does not record.
// PostgreSQL and MySQL dumps come from the database's own tools (pg_dump, mysqldump) found on PATH; SQLite's is read
// from the database in-process, so it needs no tool.
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { type CompiledSql, type DatabaseConnection, type ResolvedConnection, sql } from '../db/index.ts'
import { type EnvValues, processEnvironment } from '../env/index.ts'
import { MimarError } from '../errors/index.ts'
import { splitTopLevel, withoutComments } from '../schema/index.ts'

/** A program the dump needs is not on PATH. */
export class MissingToolError extends MimarError {
    constructor(tools: readonly string[], purpose: string, install: string) {
        super(
            'E_MISSING_TOOL',
            `${purpose} needs ${tools.join(' or ')}, and ${tools.length === 1 ? 'it is not' : 'none is'} on PATH. ${install} Then run the command again.`,
        )
    }
}

/** A program the dump ran exited with an error. */
export class ToolFailedError extends MimarError {
    constructor(tool: string, code: number | null, stderr: string) {
        const output = stderr.trim()
        super(
            'E_TOOL_FAILED',
            `${tool} failed${code === null ? '' : ` (exit code ${code})`}${output === '' ? '.' : `:\n${output.length > 2000 ? `${output.slice(0, 2000)}…` : output}`}`,
        )
    }
}

/** The first of `names` found on PATH, as an absolute path, or null. */
export function findExecutable(names: readonly string[], environment: EnvValues = processEnvironment()): string | null {
    const path = environment.PATH ?? environment.Path ?? ''
    const windows = process.platform === 'win32'
    const extensions = windows ? (environment.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter((extension) => extension !== '') : ['']
    for (const name of names) {
        for (const directory of path.split(delimiter)) {
            if (directory === '') continue
            for (const extension of extensions) {
                const candidate = join(directory, `${name}${extension}`)
                try {
                    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
                } catch {}
            }
        }
    }
    return null
}

interface ToolOptions {
    readonly environment: EnvValues
    readonly input?: string
    readonly signal?: AbortSignal
}

/** Runs a program and returns what it wrote; a non-zero exit is a `ToolFailedError`. */
function execute(file: string, args: readonly string[], options: ToolOptions): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(file, args, {
            env: options.environment as NodeJS.ProcessEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            ...(options.signal ? { signal: options.signal } : {}),
        })
        const stdout: Buffer[] = []
        const stderr: Buffer[] = []
        child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
        child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
        child.on('error', reject)
        child.on('close', (code) => {
            if (code === 0) resolve(Buffer.concat(stdout).toString('utf8'))
            else reject(new ToolFailedError(file, code, Buffer.concat(stderr).toString('utf8')))
        })
        child.stdin.on('error', () => {})
        child.stdin.end(options.input ?? '')
    })
}

/** The connection's database tools: which programs, and the settings they connect with. */
interface Tools {
    dump(connection: DatabaseConnection, table: string): Promise<string>
    load(connection: DatabaseConnection, file: string): Promise<void>
}

const install = {
    pgsql: 'Install the PostgreSQL client tools, in the same major version as the server or newer (macOS: brew install libpq, then add its bin folder to PATH; Debian and Ubuntu: apt install postgresql-client).',
    mysql: 'Install the MySQL client tools (macOS: brew install mysql-client, then add its bin folder to PATH; Debian and Ubuntu: apt install mysql-client).',
    mariadb: 'Install the MariaDB client tools (macOS: brew install mariadb; Debian and Ubuntu: apt install mariadb-client).',
}

function locate(names: readonly string[], purpose: string, help: string, environment: EnvValues): string {
    const found = findExecutable(names, environment)
    if (found === null) throw new MissingToolError(names, purpose, help)
    return found
}

function pgsqlTools(config: ResolvedConnection, environment: EnvValues, signal?: AbortSignal): Tools {
    const env: EnvValues = {
        ...environment,
        PGPASSWORD: config.password,
        PGSSLMODE: config.ssl,
        PGCONNECT_TIMEOUT: String(Math.max(1, Math.ceil(config.poolTimeoutMs / 1000))),
    }
    const target = ['--host', config.host, '--port', String(config.port), '--username', config.username, '--no-password']
    const options = { environment: env, ...(signal ? { signal } : {}) }
    return {
        async dump(_connection, table) {
            const pgDump = locate(['pg_dump'], 'Dumping a PostgreSQL schema', install.pgsql, environment)
            const structure = await execute(
                pgDump,
                [...target, '--schema-only', '--no-owner', '--no-privileges', '--dbname', config.database],
                options,
            )
            const rows = await execute(
                pgDump,
                [...target, '--data-only', '--inserts', '--no-owner', '--no-privileges', `--table=${table}`, '--dbname', config.database],
                options,
            )
            // pg_dump 17.6 and later fence the file with \restrict and \unrestrict, which older psql versions refuse.
            const clean = (text: string) => text.replace(/^\\(un)?restrict\b.*\n?/gm, '')
            return `${clean(structure).trimEnd()}\n\n${clean(rows).trim()}\n`
        },
        async load(_connection, file) {
            const psql = locate(['psql'], 'Loading a PostgreSQL schema dump', install.pgsql, environment)
            await execute(
                psql,
                [
                    ...target,
                    '--no-psqlrc',
                    '--quiet',
                    '--single-transaction',
                    '--set',
                    'ON_ERROR_STOP=1',
                    '--file',
                    file,
                    '--dbname',
                    config.database,
                ],
                options,
            )
        },
    }
}

/** An option file value: quoted, with backslashes and quotes escaped. */
function optionValue(value: string): string {
    return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function mysqlTools(config: ResolvedConnection, mariadb: boolean, environment: EnvValues, signal?: AbortSignal): Tools {
    const dumpNames = mariadb ? ['mariadb-dump', 'mysqldump'] : ['mysqldump', 'mariadb-dump']
    const clientNames = mariadb ? ['mariadb', 'mysql'] : ['mysql', 'mariadb']
    const options = { environment, ...(signal ? { signal } : {}) }
    const help = mariadb ? install.mariadb : install.mysql

    /** Runs `work` with an option file holding the password, so it never appears in the process list. */
    const withOptionFile = async <T>(program: string, work: (file: string, mariadbClient: boolean) => Promise<T>): Promise<T> => {
        const mariadbClient = /mariadb/i.test(await execute(program, ['--version'], options))
        const lines = ['[client]', `user=${optionValue(config.username)}`, `password=${optionValue(config.password)}`]
        if (config.host.startsWith('/')) lines.push(`socket=${optionValue(config.host)}`)
        else lines.push(`host=${optionValue(config.host)}`, `port=${config.port}`)
        if (mariadbClient) {
            if (config.ssl === 'disable') lines.push('skip-ssl')
            else if (config.ssl === 'verify-full') lines.push('ssl', 'ssl-verify-server-cert')
            else lines.push('ssl')
        } else {
            lines.push(
                `ssl-mode=${{ disable: 'DISABLED', prefer: 'PREFERRED', require: 'REQUIRED', 'verify-full': 'VERIFY_IDENTITY' }[config.ssl]}`,
            )
        }
        const directory = await mkdtemp(join(tmpdir(), 'mimar-mysql-'))
        const file = join(directory, 'client.cnf')
        try {
            await writeFile(file, `${lines.join('\n')}\n`, { mode: 0o600 })
            return await work(file, mariadbClient)
        } finally {
            await rm(directory, { recursive: true, force: true })
        }
    }

    return {
        async dump(_connection, table) {
            const program = locate(dumpNames, 'Dumping a MySQL schema', help, environment)
            return withOptionFile(program, async (file, mariadbClient) => {
                const common = [`--defaults-extra-file=${file}`, '--skip-lock-tables', ...(mariadbClient ? [] : ['--set-gtid-purged=OFF'])]
                const structure = await execute(
                    program,
                    [...common, '--no-data', '--skip-add-drop-table', '--skip-comments', '--no-tablespaces', '--routines', config.database],
                    options,
                )
                const rows = await execute(
                    program,
                    [
                        ...common,
                        '--no-create-info',
                        '--skip-extended-insert',
                        '--skip-routines',
                        '--skip-triggers',
                        '--compact',
                        config.database,
                        table,
                    ],
                    options,
                )
                // The next id of each table is data, not structure.
                return `${structure.replace(/ AUTO_INCREMENT=\d+/g, '').trimEnd()}\n\n${rows.trim()}\n`
            })
        },
        async load(_connection, dumpFile) {
            const program = locate(clientNames, 'Loading a MySQL schema dump', help, environment)
            const input = await readFile(dumpFile, 'utf8')
            await withOptionFile(program, (file) =>
                execute(program, [`--defaults-extra-file=${file}`, config.database], { ...options, input }),
            )
        },
    }
}

function statement(text: string): CompiledSql {
    return { sql: text, bindings: [] }
}

/** SQLite's dump is read from `sqlite_master` in-process: tables, then indexes, views and triggers, in the order they were made. */
const sqliteTools: Tools = {
    async dump(connection, table) {
        const { rows } = await connection.run(
            sql`select sql from sqlite_master where sql is not null and name not like 'sqlite_%'
                order by case type when 'table' then 0 when 'index' then 1 when 'view' then 2 else 3 end, rowid`,
            'schema:dump',
        )
        const parts = rows.map((row) => `${String(row.sql).trim()};`)
        const quoted = sql.identifier(table)
        const { rows: records } = await connection.run(
            sql`select quote(id) as id, quote(name) as name, quote(batch) as batch, quote(ran_at) as ran_at from ${quoted} order by id`,
            'schema:dump',
        )
        const name = `"${table.replaceAll('"', '""')}"`
        for (const record of records) {
            parts.push(
                `insert into ${name} ("id", "name", "batch", "ran_at") values (${record.id}, ${record.name}, ${record.batch}, ${record.ran_at});`,
            )
        }
        return `-- The schema of a SQLite database, written by mimar schema:dump.\n\n${parts.join('\n\n')}\n`
    },
    async load(connection, file) {
        for (const text of sqliteStatements(await readFile(file, 'utf8'))) await connection.run(statement(text), 'migrate')
    },
}

/** The statements of a SQLite dump. A trigger's body holds statements of its own, ended by `end`. */
export function sqliteStatements(text: string): string[] {
    const statements: string[] = []
    let trigger: string | null = null
    for (const part of splitTopLevel(text, ';')) {
        const code = withoutComments(part)
        if (code === '') continue
        if (trigger !== null) {
            trigger = `${trigger};\n${code}`
            if (/\bend$/i.test(trigger)) {
                statements.push(trigger)
                trigger = null
            }
            continue
        }
        if (/^create\s+(temp\s+|temporary\s+)?trigger\b/i.test(code) && !/\bend$/i.test(code)) trigger = code
        else statements.push(code)
    }
    if (trigger !== null) statements.push(trigger)
    return statements
}

function toolsFor(connection: DatabaseConnection, environment: EnvValues, signal?: AbortSignal): Tools {
    const { config } = connection
    switch (connection.grammar.name) {
        case 'sqlite':
            return sqliteTools
        case 'pgsql':
            return pgsqlTools(config, environment, signal)
        case 'mysql':
            return mysqlTools(config, false, environment, signal)
        case 'mariadb':
            return mysqlTools(config, true, environment, signal)
        default:
            throw new MimarError(
                'E_DUMP_UNSUPPORTED',
                `The connection "${connection.name}" uses the grammar "${connection.grammar.name}", which schema:dump does not know. Dumps work on sqlite, pgsql, mysql and mariadb connections.`,
            )
    }
}

export interface DumpOptions {
    /** The migrations table, whose rows the dump carries. Default `migrations`. */
    readonly table?: string
    /** The environment the tools run with (PATH, and the variables they read). Default: this process's. */
    readonly environment?: EnvValues
    readonly signal?: AbortSignal
}

/** Writes the connection's schema, and the rows of its migrations table, to `file`. */
export async function dumpSchema(connection: DatabaseConnection, file: string, options: DumpOptions = {}): Promise<void> {
    const tools = toolsFor(connection, options.environment ?? processEnvironment(), options.signal)
    const text = await tools.dump(connection, options.table ?? 'migrations')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
}

/** Runs a schema dump's statements on the connection's database. */
export async function loadSchema(connection: DatabaseConnection, file: string, options: DumpOptions = {}): Promise<void> {
    const tools = toolsFor(connection, options.environment ?? processEnvironment(), options.signal)
    await tools.load(connection, file)
    connection.forgetColumns()
}
