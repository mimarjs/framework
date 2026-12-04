// Column types per database for the conformance suites' tables, standing in for the schema builder.
export const columnTypes = {
    sqlite: {
        id: 'integer primary key autoincrement',
        instant: 'timestamp',
        date: 'date',
        time: 'time',
        boolean: 'boolean',
        json: 'json',
        bigint: 'bigint',
        decimal: 'decimal(12, 2)',
        binary: 'blob',
        text: 'varchar(200)',
        reference: 'integer',
    },
    pgsql: {
        id: 'bigserial primary key',
        instant: 'timestamp(6)',
        date: 'date',
        time: 'time(6)',
        boolean: 'boolean',
        json: 'jsonb',
        bigint: 'bigint',
        decimal: 'numeric(12, 2)',
        binary: 'bytea',
        text: 'varchar(200)',
        reference: 'bigint',
    },
    mysql: {
        id: 'bigint unsigned auto_increment primary key',
        instant: 'datetime(6)',
        date: 'date',
        time: 'time(6)',
        boolean: 'tinyint(1)',
        json: 'json',
        bigint: 'bigint',
        decimal: 'decimal(12, 2)',
        binary: 'blob',
        text: 'varchar(200)',
        reference: 'bigint unsigned',
    },
} as const

/** The types for a grammar; MariaDB's are MySQL's. */
export function columnTypesFor(grammar: string): (typeof columnTypes)[keyof typeof columnTypes] {
    return columnTypes[grammar === 'mariadb' ? 'mysql' : (grammar as keyof typeof columnTypes)]
}
