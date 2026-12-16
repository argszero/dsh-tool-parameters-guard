# dsh-tool-parameters-guard

Rejects a raw tool registration whose `parameters` is not an object-rooted JSON
Schema, before the registry retains it. Answers
[discussion #15772](https://github.com/deepseek-ai/deepseek-harness/discussions/15772).

## What breaks without it

`ctx.tools.register()` validates `output.schema`, `timeoutMs` and the reserved
`run_code` name. It never looks at `parameters`. So a third-party plugin can
hand it a definition whose `parameters` is still `defineTool()`'s flat property
map:

```js
ctx.tools.register({
  name: 'example_tool',
  description: 'Example',
  parameters: {
    title: { type: 'string', description: 'Example title' },
  },
  output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  execute: async () => '',
})
```

`defineTool()` compiles that map into `{ type: "object", properties: { … } }`
before it builds a definition, so a raw registration skips the step that makes
the value a schema. The registry keeps it, `projectToolSchema()` only checks
that it is lossless JSON, and the flat map is forwarded to the provider
unchanged. The provider rejects the request:

```text
Invalid schema for function 'example_tool': at '/title': {"type":"string","description":"Example title"} is not of type "string"
```

Every model request in that profile then fails, not just the turn that used the
tool. PTC mode hides the mistake, because the model only receives `run_code`.

## What this plugin does

It wraps `ctx.tools.register` on the tools service instance and runs one check
before the registry keeps a definition:

- `parameters` must be a plain object;
- a non-empty schema must declare `type: "object"`.

A rejection is a `TypeError` naming the tool, thrown before `register` is
called, so nothing is retained and a plugin that throws during activation rolls
back the registrations it already made.

```text
TypeError: tool "example_tool" parameters must declare type "object"; use defineTool() for the property-map shorthand
```

The empty schema `{}` stays accepted: it is a valid schema for any arguments.

## What it deliberately does not do

It does not validate the rest of the schema. DSH's own
`assertSupportedJsonSchema()` covers a narrower enforced subset, and the
reporter notes it rejects raw schemas shipped tools already use — `$schema`,
`format`, `minLength` alongside `oneOf`. Reusing it here would reject valid
registrations, so wider JSON Schema validation stays with the provider.

It does not repair a definition. Arguments are readonly and deep frozen, and
`PreToolDecision` excludes input rewriting, so no later listener can fix a
definition's schema; the check has to run before the registry keeps it.

It does not touch a definition that passes. The registered object is the
caller's own, not a copy, and the disposer the registry issues is returned
untouched.

## Install

Not published to npm. Install from the public repository:

```sh
dsh plugin add github:argszero/dsh-tool-parameters-guard#v0.1.0
```

## Configure

```yaml
- id: tool-parameters-guard
  name: '@argszero/dsh-tool-parameters-guard'
  config:
    mode: reject   # reject | warn | off
    warnLimit: 20  # how many rejections are reported before the rest are counted silently
```

| key | default | meaning |
|---|---|---|
| `mode` | `reject` | `reject` throws before the registry keeps the definition; `warn` reports and keeps it; `off` mounts nothing |
| `warnLimit` | `20` | bounds reporting, so a plugin that registers in a loop cannot fill the log |

## Behaviour covered

`npm test` runs 23 tests: the report's own reproduction, the non-object shapes,
the empty schema, seven schema shapes shipped tools use (including the ones
DSH's subset validator rejects), survival of earlier registrations, `warn` mode
and its bound, identity of the registered object, double mount, dispose,
service views, configuration, and the Standard Schema descriptor.

Nine mutation arms each remove one behaviour and are checked to fail named
tests: object-root check, plain-object check, empty-schema tolerance, `warn`
mode, dispose ownership, definition identity, the installed brand, the warn
report, and the `warnLimit` bound.

## Limits

- Only registrations that pass through this service instance are checked. A
  definition handed to a registry the plugin does not wrap is not covered.
- `warn` mode reports through the plugin logger; with `warnLimit: 0` it counts
  rejections without reporting any.
- Unmounting restores the service's own `register`. A definition already
  retained before the guard mounted is not re-checked.

## License

MIT