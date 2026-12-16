/** Values the `mode` setting accepts. */
export declare const MODES: readonly ['reject', 'warn', 'off']

/** Accepted values for `mode`. */
export type GuardMode = 'reject' | 'warn' | 'off'

/** Defaults for every setting. */
export declare const DEFAULTS: Readonly<{ mode: 'reject'; warnLimit: 20 }>

/** Raw configuration as written in a mount row. */
export interface GuardConfig {
  /** `reject` throws before the registry keeps the definition; `warn` reports and keeps it; `off` mounts nothing. */
  mode?: GuardMode
  /** How many rejections are reported before the rest are counted silently. */
  warnLimit?: number
}

/** Configuration with every default applied. */
export interface ResolvedSettings {
  mode: GuardMode
  warnLimit: number
}

/** Standard Schema descriptor so dsh validates a mount row before `apply`. */
export declare const Config: {
  '~standard': {
    version: 1
    vendor: 'dsh-tool-parameters-guard'
    validate: (row: unknown) => { value: ResolvedSettings } | { issues: Array<{ message: string }> }
  }
}

/**
 * Resolve a service view down to the instance whose own methods the engine calls.
 * @param value - a service, a view of one, or a plain object.
 * @returns the innermost object reachable through the view link.
 */
export declare function instanceOf<T>(value: T): T

/**
 * Whether a value is a plain object rather than an array, a class instance, or a primitive.
 * @param value - the candidate.
 * @returns true for an ordinary object.
 */
export declare function isPlainObject(value: unknown): boolean

/**
 * The one check this package makes on a definition's `parameters`.
 * @param definition - the definition handed to `register()`.
 * @returns a violation string, or `undefined` when the parameters pass.
 */
export declare function parametersViolation(definition: unknown): string | undefined

/**
 * Validate and complete a configuration object.
 * @param config - the raw `config:` block from a mount row.
 * @returns settings with every default applied.
 * @throws when a value is outside what the plugin implements.
 */
export declare function resolveSettings(config: unknown): ResolvedSettings

/** The counters and teardown the wrapper exposes. */
export interface GuardHandle {
  /** Definitions seen through the wrapper since activation. */
  readonly checked: number
  /** Definitions the wrapper turned away since activation. */
  readonly rejected: number
  /** Remove the wrapper, leaving the service's own method in place. */
  dispose(): void
}

/**
 * Wrap one tools service so every definition is checked before the registry keeps it.
 * @param tools - the tools service, or a view of it.
 * @param config - raw configuration, validated here.
 * @param report - optional sink for `warn` mode messages.
 * @returns a handle exposing the counters and a disposer that restores `register`.
 * @throws when the value has no `register`.
 */
export declare function wrapTools(tools: unknown, config: unknown, report?: (message: string) => void): GuardHandle

/** This plugin needs the tools service to exist before it can wrap it. */
export declare const inject: ['tools']

/**
 * Mount the guard.
 * @param ctx - the plugin's cordis context.
 * @param config - raw configuration from the mount row.
 */
export declare function apply(ctx: unknown, config?: unknown): void