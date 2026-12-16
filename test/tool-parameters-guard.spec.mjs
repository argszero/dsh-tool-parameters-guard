/**
 * Behaviour under test: a raw registration whose `parameters` is not an
 * object-rooted JSON Schema is turned away before the registry keeps it, and
 * every schema the shipped tools actually use passes.
 *
 * The two failure shapes are the ones discussion #15772 names: `parameters`
 * still carrying `defineTool()`'s flat property map, and `parameters` not being
 * an object at all. Both are retained by the core registry today and forwarded
 * to the provider unchanged, so the request fails instead of the turn.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  apply,
  Config,
  DEFAULTS,
  inject,
  instanceOf,
  isPlainObject,
  MODES,
  parametersViolation,
  resolveSettings,
  wrapTools,
} from '../lib/index.js'

/**
 * A tools service shaped like the real one: `register` is a prototype method,
 * it keeps the definition it was handed by reference, and it answers a disposer.
 * @param retained - observer for each definition the registry kept.
 */
function service(retained = []) {
  class FakeTools {
    register(definition) {
      retained.push(definition)
      return () => {
        const at = retained.indexOf(definition)
        if (at >= 0) retained.splice(at, 1)
      }
    }
  }
  return { tools: new FakeTools(), retained }
}

/**
 * A definition shaped like `defineTool`'s output.
 * @param name - the tool name.
 * @param parameters - the value under test.
 */
function definition(name, parameters) {
  return {
    name,
    description: 'fake',
    parameters,
    output: { schema: { type: 'string' }, render: () => [] },
    async execute() { return '' },
  }
}

/** The flat property map from the report, which `defineTool()` compiles before building a definition. */
const FLAT_MAP = { title: { type: 'string', description: 'Example title' } }

/** An object-rooted schema, as `parameterSchemaSpecToJsonSchema()` produces. */
const OBJECT_SCHEMA = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] }

test('the report\'s flat property map is rejected and nothing is retained', () => {
  const { tools, retained } = service()
  const handle = wrapTools(tools, {})

  assert.throws(
    () => tools.register(definition('example_tool', FLAT_MAP)),
    (error) => {
      assert.ok(error instanceof TypeError, 'rejection must be a TypeError')
      assert.match(error.message, /tool "example_tool" parameters must declare type "object"/)
      assert.match(error.message, /use defineTool\(\) for the property-map shorthand/)
      return true
    },
  )
  assert.deepEqual(retained, [], 'a rejected definition must not reach the registry')
  assert.equal(handle.checked, 1)
  assert.equal(handle.rejected, 1)
})

test('a non-object parameters value is rejected with the object message', () => {
  const { tools, retained } = service()
  wrapTools(tools, {})

  for (const value of [undefined, null, [], 'object', 42]) {
    assert.throws(
      () => tools.register(definition(`tool-${String(value)}`, value)),
      /parameters must be a JSON Schema object/,
      `value ${JSON.stringify(value)} must be rejected as a non-object`,
    )
  }
  assert.deepEqual(retained, [])
})

test('an empty schema is accepted, because it is a valid schema for any arguments', () => {
  const { tools, retained } = service()
  const handle = wrapTools(tools, {})

  const disposer = tools.register(definition('no-args', {}))

  assert.equal(retained.length, 1)
  assert.equal(handle.rejected, 0)
  assert.equal(typeof disposer, 'function', 'the registry\'s own disposer must be returned untouched')
})

test('every schema shape the shipped tools use passes', () => {
  const { tools, retained } = service()
  const handle = wrapTools(tools, {})

  // The reporter's own note: DSH's narrower subset validator rejects these, so
  // they must pass here.
  const accepted = [
    OBJECT_SCHEMA,
    { type: 'object' },
    { type: 'object', additionalProperties: false },
    { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { q: { type: 'string' } } },
    { type: 'object', properties: { name: { type: 'string', format: 'email', minLength: 3 } } },
    { type: 'object', oneOf: [{ type: 'string' }, { type: 'number' }] },
    Object.create(null),
  ]
  accepted.forEach((schema, index) => {
    const name = `accepted-${index}`
    tools.register(definition(name, schema))
    assert.equal(parametersViolation({ name, parameters: schema }), undefined, `${name} must pass`)
  })

  assert.equal(retained.length, accepted.length)
  assert.equal(handle.rejected, 0)
})

test('a rejected definition leaves earlier registrations in place', () => {
  const { tools, retained } = service()
  wrapTools(tools, {})

  tools.register(definition('first', OBJECT_SCHEMA))
  assert.throws(() => tools.register(definition('second', FLAT_MAP)), /"second"/)

  assert.deepEqual(retained.map(entry => entry.name), ['first'], 'the earlier tool must survive')
})

test('warn mode reports and still registers, and stays silent past warnLimit', () => {
  const { tools, retained } = service()
  const lines = []
  const handle = wrapTools(tools, { mode: 'warn', warnLimit: 2 }, message => lines.push(message))

  for (let index = 0; index < 5; index += 1) {
    tools.register(definition(`noisy-${index}`, FLAT_MAP))
  }

  assert.equal(retained.length, 5, 'warn mode must not withhold the definition')
  assert.equal(handle.rejected, 5)
  assert.equal(lines.length, 2, 'reporting is bounded by warnLimit')
  assert.match(lines[0], /tool "noisy-0" parameters must declare type "object"/)
  assert.match(lines[0], /mode "warn"/)
})

test('warnLimit 0 counts rejections without reporting any', () => {
  const { tools } = service()
  const lines = []
  const handle = wrapTools(tools, { mode: 'warn', warnLimit: 0 }, message => lines.push(message))

  tools.register(definition('quiet', FLAT_MAP))

  assert.deepEqual(lines, [])
  assert.equal(handle.rejected, 1)
})

test('the definition object is never copied or mutated', () => {
  const { tools, retained } = service()
  wrapTools(tools, {})

  const built = definition('echo', OBJECT_SCHEMA)
  tools.register(built)

  assert.equal(retained[0], built, 'the registry must keep the caller\'s own object')
  assert.deepEqual(built.parameters, OBJECT_SCHEMA)
})

test('a second mount does not stack a wrapper on the first', () => {
  const { tools } = service()
  const first = wrapTools(tools, {})
  const second = wrapTools(tools, {})

  assert.equal(second.checked, 0)
  assert.equal(second.rejected, 0)
  second.dispose()
  assert.throws(() => tools.register(definition('still-guarded', FLAT_MAP)), /"still-guarded"/, 'the first guard must survive the second dispose')
  first.dispose()
})

test('dispose restores the service\'s own register', () => {
  const { tools, retained } = service()
  const handle = wrapTools(tools, {})

  handle.dispose()

  assert.equal(tools.register[Symbol.for("dsh-tool-parameters-guard.installed")], undefined, 'the wrapper must be gone from the instance')
  tools.register(definition('after-dispose', FLAT_MAP))
  assert.equal(retained.length, 1, 'after dispose the core registry keeps whatever it is handed')
})

test('an empty disposer from a no-op second mount leaves the live wrapper alone', () => {
  const { tools, retained } = service()
  const first = wrapTools(tools, {})
  const second = wrapTools(tools, {})
  // The second mount is a no-op, so it owns nothing and its dispose is empty;
  // the first still owns the one wrapper that exists.
  second.dispose()
  assert.throws(() => tools.register(definition('after-noop-dispose', FLAT_MAP)), /"after-noop-dispose"/,
    'an empty disposer must not remove the live wrapper')
  first.dispose()
  tools.register(definition('after-first-dispose', FLAT_MAP))
  assert.equal(retained.length, 1, 'the first dispose must restore the service')
})

test('dispose leaves a wrapper another plugin installed in its place', () => {
  const { tools, retained } = service()
  const handle = wrapTools(tools, {})

  // Another plugin shadows `register` after this guard mounted. Disposing this
  // guard must not remove a wrapper it does not own. The foreign wrapper
  // delegates to the prototype method, so it does not call back into itself.
  const prototypeRegister = Object.getPrototypeOf(tools).register
  const foreign = function foreign(definition) { return prototypeRegister.call(tools, definition) }
  Object.defineProperty(foreign, Symbol.for('other-plugin.installed'), { value: true })
  tools.register = foreign

  handle.dispose()

  assert.equal(tools.register, foreign, 'the foreign wrapper must survive this guard\'s dispose')
  tools.register(definition('through-foreign', FLAT_MAP))
  assert.equal(retained.length, 1)
})

test('a service without register is refused at mount, not at first call', () => {
  assert.throws(() => wrapTools({}, {}), /tools service has no register/)
  assert.throws(() => wrapTools(null, {}), /tools service has no register/)
})

test('the wrapper is installed on the instance behind a service view', () => {
  const { tools, retained } = service()
  const view = { [Symbol.for('cordis.original')]: tools }

  wrapTools(view, {})

  assert.throws(() => tools.register(definition('through-view', FLAT_MAP)), /"through-view"/,
    'the guard must sit on the instance the engine calls')
  assert.equal(retained.length, 0)
})

test('a traced view is resolved to the innermost object', () => {
  const { tools } = service()
  const outer = { [Symbol.for('cordis.original')]: { [Symbol.for('cordis.original')]: tools } }

  assert.equal(instanceOf(outer), tools)
  assert.equal(instanceOf(tools), tools)
})

test('the guard is idempotent across a dispose and remount cycle', () => {
  const { tools } = service()
  const first = wrapTools(tools, {})
  first.dispose()
  const second = wrapTools(tools, {})

  assert.equal(second.checked, 0, 'the remount installs a fresh wrapper')
  assert.throws(() => tools.register(definition('remounted', FLAT_MAP)), /"remounted"/)
  second.dispose()
})

test('isPlainObject rejects the shapes a schema may not be', () => {
  assert.equal(isPlainObject({}), true)
  assert.equal(isPlainObject(Object.create(null)), true)
  assert.equal(isPlainObject([]), false)
  assert.equal(isPlainObject(null), false)
  assert.equal(isPlainObject('object'), false)
  assert.equal(isPlainObject(new Date()), false)
  assert.equal(isPlainObject(new (class Schema {})()), false)
})

test('a definition with no name is still reported', () => {
  assert.match(parametersViolation({ parameters: FLAT_MAP }), /tool "\(unnamed\)"/)
  assert.match(parametersViolation(undefined), /tool "\(unnamed\)"/)
})

test('resolveSettings applies defaults and refuses a typo', () => {
  assert.deepEqual(resolveSettings(undefined), DEFAULTS)
  assert.deepEqual(resolveSettings({}), DEFAULTS)
  assert.deepEqual(resolveSettings({ mode: 'off', warnLimit: 0 }), { mode: 'off', warnLimit: 0 })
  assert.throws(() => resolveSettings({ mode: 'strict' }), /mode must be one of/)
  assert.throws(() => resolveSettings({ log: true }), /unknown config key "log"/)
  assert.throws(() => resolveSettings({ warnLimit: -1 }), /non-negative safe integer/)
  assert.throws(() => resolveSettings([]), /config must be an object/)
})

test('Config validates a mount row through the Standard Schema descriptor', () => {
  assert.equal(Config['~standard'].version, 1)
  const good = Config['~standard'].validate({ mode: 'warn' })
  assert.deepEqual(good.value, { mode: 'warn', warnLimit: DEFAULTS.warnLimit })
  const bad = Config['~standard'].validate({ mode: 'nope' })
  assert.equal(bad.value, undefined)
  assert.equal(bad.issues.length, 1)
  assert.match(bad.issues[0].message, /mode must be one of/)
})

test('the plugin declares the tools service it needs', () => {
  assert.deepEqual(inject, ['tools'])
  assert.deepEqual(MODES, ['reject', 'warn', 'off'])
})

test('apply installs the guard on ctx.tools and unmounting removes it', () => {
  const { tools, retained } = service()
  const disposers = []
  const warnings = []
  const ctx = {
    tools,
    logger: { warn: message => warnings.push(message) },
    effect: fn => disposers.push(fn()),
  }

  apply(ctx)

  assert.throws(() => tools.register(definition('mounted', FLAT_MAP)), /"mounted"/)
  assert.equal(retained.length, 0)
  assert.equal(disposers.length, 1)

  for (const dispose of disposers) dispose()

  tools.register(definition('unmounted', FLAT_MAP))
  assert.equal(retained.length, 1, 'unmounting must restore the service')
})

test('apply in off mode installs nothing', () => {
  const { tools, retained } = service()
  const disposers = []
  apply({ tools, logger: { warn: () => {} }, effect: fn => disposers.push(fn()) }, { mode: 'off' })

  tools.register(definition('untouched', FLAT_MAP))

  assert.equal(retained.length, 1)
  assert.equal(disposers.length, 0)
})

test('apply routes warn-mode reports through the plugin logger', () => {
  const { tools } = service()
  const warnings = []
  apply({ tools, logger: { warn: message => warnings.push(message) }, effect: fn => fn() }, { mode: 'warn' })

  tools.register(definition('logged', FLAT_MAP))

  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /tool-parameters-guard: tool "logged" parameters must declare type "object"/)
})