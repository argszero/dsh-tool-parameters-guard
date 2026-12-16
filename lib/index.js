/**
 * Reject a raw tool registration whose `parameters` is not an object-rooted
 * JSON Schema, before the registry retains it.
 *
 * Discussion #15772 reports the failure this closes. A third-party plugin can
 * hand `ctx.tools.register()` a definition whose `parameters` is still
 * `defineTool()`'s flat property map instead of a JSON Schema:
 *
 * ```js
 * ctx.tools.register({
 *   name: 'example_tool',
 *   parameters: { title: { type: 'string' } },
 *   ...
 * })
 * ```
 *
 * `defineTool()` compiles that map into `{ type: 'object', properties: { … } }`
 * before a definition is built, so a raw registration skips the step that makes
 * the value a schema. The registry validates `output.schema`, `timeoutMs` and
 * the reserved name, and never looks at `parameters`; `projectToolSchema()`
 * only checks that the value is lossless JSON. So the flat map is retained and
 * forwarded to the provider unchanged, and every model request in that profile
 * fails on the schema rather than on the turn that used the tool. PTC mode
 * hides the mistake, because the model only receives `run_code`.
 *
 * The rule enforced here is the one the reporter's own patch proposes:
 * `parameters` must be a plain object, and a non-empty schema must declare
 * `type: 'object'`. The empty schema `{}` stays accepted, because it is a
 * valid schema for any arguments. Wider JSON Schema validation stays with the
 * provider on purpose: DSH's own `assertSupportedJsonSchema()` covers a
 * narrower enforced subset and rejects raw schemas that shipped tools use, so
 * reusing it here would reject valid registrations.
 *
 * The seam is registration. Arguments are readonly and deep frozen, and
 * `PreToolDecision` excludes input rewriting, so no later listener can repair a
 * definition; `register(tool)` inserts the definition by reference, so the
 * check has to run before the registry keeps it.
 */

/** Values the `mode` setting accepts. */
export const MODES = Object.freeze(['reject', 'warn', 'off'])

/** Defaults for every setting. */
export const DEFAULTS = Object.freeze({
  mode: 'reject',
  warnLimit: 20,
})

/** Marks a `register` this package installed, so a later mount does not stack on it. */
const INSTALLED = Symbol.for('dsh-tool-parameters-guard.installed')

/**
 * Resolve a service view down to the instance whose own methods the engine calls.
 * @param value - a service, a view of one, or a plain object.
 * @returns the innermost object reachable through the view link.
 */
export function instanceOf(value) {
  let current = value
  for (let depth = 0; depth < 8; depth += 1) {
    const inner = current?.[Symbol.for('cordis.original')]
    if (inner === undefined || inner === current) return current
    current = inner
  }
  return current
}

/**
 * Whether a value is a plain object rather than an array, a class instance, or a primitive.
 * @param value - the candidate.
 * @returns true for an ordinary object.
 */
export function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * The one check this package makes on a definition's `parameters`.
 *
 * Both branches name the tool, because the definition is what a plugin author
 * has to find in their own source.
 * @param definition - the definition handed to `register()`.
 * @returns a violation string, or `undefined` when the parameters pass.
 */
export function parametersViolation(definition) {
  const name = typeof definition?.name === 'string' ? definition.name : '(unnamed)'
  const parameters = definition?.parameters
  if (!isPlainObject(parameters)) {
    return `tool "${name}" parameters must be a JSON Schema object`
  }
  if (Object.keys(parameters).length > 0 && parameters.type !== 'object') {
    return `tool "${name}" parameters must declare type "object"; use defineTool() for the property-map shorthand`
  }
  return undefined
}

/**
 * Validate and complete a configuration object.
 * @param config - the raw `config:` block from a mount row.
 * @returns settings with every default applied.
 * @throws when a value is outside what the plugin implements.
 */
export function resolveSettings(config) {
  const source = config ?? {}
  if (typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('tool-parameters-guard: config must be an object')
  }
  for (const key of Object.keys(source)) {
    if (!(key in DEFAULTS)) {
      throw new TypeError(`tool-parameters-guard: unknown config key "${key}"`)
    }
  }
  const mode = source.mode ?? DEFAULTS.mode
  if (!MODES.includes(mode)) {
    throw new TypeError(`tool-parameters-guard: mode must be one of ${MODES.map(value => `"${value}"`).join(', ')}`)
  }
  const warnLimit = source.warnLimit ?? DEFAULTS.warnLimit
  if (!Number.isSafeInteger(warnLimit) || warnLimit < 0) {
    throw new TypeError('tool-parameters-guard: warnLimit must be a non-negative safe integer')
  }
  return { mode, warnLimit }
}

/**
 * Validate a mount row through the Standard Schema descriptor cordis reads.
 * @param row - the raw configuration object.
 * @returns either issues or the resolved settings.
 */
function validate(row) {
  try {
    return { value: resolveSettings(row) }
  } catch (error) {
    return { issues: [{ message: error.message }] }
  }
}

/** Standard Schema descriptor so dsh validates a mount row before `apply`. */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-tool-parameters-guard',
    validate,
  },
}

/**
 * Wrap one tools service so every definition is checked before the registry keeps it.
 *
 * The definition object is never copied and never mutated: a passing definition
 * reaches the registry exactly as the caller built it, and the disposer the
 * registry issues is returned untouched. A rejected definition throws before
 * `register` is called at all, so nothing is retained and a plugin that throws
 * during activation rolls back its earlier registrations.
 * @param tools - the tools service, or a view of it.
 * @param config - raw configuration, validated here.
 * @param report - optional sink for `warn` mode messages.
 * @returns a handle exposing the counters and a disposer that restores `register`.
 * @throws when the value has no `register`, so a wrong mount is reported at
 *   activation instead of at the first tool call.
 */
export function wrapTools(tools, config, report = () => {}) {
  const settings = resolveSettings(config)
  const target = instanceOf(tools)
  const original = target?.register
  if (typeof original !== 'function') {
    throw new TypeError('tool-parameters-guard: tools service has no register')
  }
  if (original[INSTALLED] === true) {
    // A second mount would wrap the first one and restore it on dispose, which
    // leaves a dead wrapper in place. One guard per service is the contract.
    return { checked: 0, rejected: 0, dispose() {} }
  }

  const counters = { checked: 0, rejected: 0 }
  let warned = 0

  /**
   * Report one rejection, bounded by `warnLimit` so a plugin that registers in
   * a loop cannot fill the log.
   * @param message - the violation to report.
   */
  const reportOnce = (message) => {
    if (settings.warnLimit <= 0 || warned >= settings.warnLimit) return
    warned += 1
    report(message)
  }

  /**
   * The wrapper installed in place of the service's `register`.
   * @param definition - the definition the caller built.
   * @returns the registry's own disposer, untouched.
   * @throws TypeError when the parameters are malformed and `mode` is `reject`.
   */
  const register = function register(definition) {
    counters.checked += 1
    const violation = parametersViolation(definition)
    if (violation !== undefined) {
      counters.rejected += 1
      if (settings.mode === 'warn') {
        reportOnce(`${violation} (registered anyway; mode "warn")`)
        return original.call(this, definition)
      }
      throw new TypeError(violation)
    }
    return original.call(this, definition)
  }
  Object.defineProperty(register, INSTALLED, { value: true })

  target.register = register

  return {
    /** Definitions seen through the wrapper since activation. */
    get checked() { return counters.checked },
    /** Definitions the wrapper turned away since activation. */
    get rejected() { return counters.rejected },
    /** Remove the wrapper, leaving the service's own method in place. */
    dispose() {
      if (target.register === register) {
        Reflect.deleteProperty(target, 'register')
      }
    },
  }
}

/** This plugin needs the tools service to exist before it can wrap it. */
export const inject = ['tools']

/**
 * Mount the guard.
 * @param ctx - the plugin's cordis context.
 * @param config - raw configuration from the mount row.
 */
export function apply(ctx, config = {}) {
  const settings = resolveSettings(config)
  if (settings.mode === 'off') return
  const handle = wrapTools(ctx.tools, settings, message => ctx.logger?.warn(`tool-parameters-guard: ${message}`))
  // `effect` registers the returned disposer against this fiber, so unmounting
  // the plugin restores the service instead of leaving a wrapper behind.
  ctx.effect(() => handle.dispose)
}