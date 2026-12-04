// Standard Schema v1 (https://standardschema.dev): the interface Zod, Valibot and ArkType implement. Mimar's rules and
// inputs implement it, and inputs accept any schema that does. The interface is written out here; it is a contract,
// not a dependency.

export interface StandardSchemaV1<Input = unknown, Output = Input> {
    readonly '~standard': StandardSchemaV1.Props<Input, Output>
}

export declare namespace StandardSchemaV1 {
    interface Props<Input = unknown, Output = Input> {
        readonly version: 1
        readonly vendor: string
        readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>
        readonly types?: Types<Input, Output> | undefined
    }
    type Result<Output> = SuccessResult<Output> | FailureResult
    interface SuccessResult<Output> {
        readonly value: Output
        readonly issues?: undefined
    }
    interface FailureResult {
        readonly issues: readonly Issue[]
    }
    interface Issue {
        readonly message: string
        readonly path?: readonly (PropertyKey | PathSegment)[] | undefined
    }
    interface PathSegment {
        readonly key: PropertyKey
    }
    interface Types<Input = unknown, Output = Input> {
        readonly input: Input
        readonly output: Output
    }
    type InferOutput<Schema extends StandardSchemaV1> = NonNullable<Schema['~standard']['types']>['output']
}

export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
    return (
        typeof value === 'object' &&
        value !== null &&
        '~standard' in value &&
        typeof (value as StandardSchemaV1)['~standard']?.validate === 'function'
    )
}
