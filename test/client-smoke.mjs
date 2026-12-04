/**
 * Wiring check for the browser half.
 *
 * The real browser supplies React, the loader and the slot registry; here we
 * replay just enough of each to prove the module registers the consultant row
 * with the slot, id and injected remote it needs.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
}

const primitives = {
  Switch: function Switch() {},
}

const registered = []
const injectedSlots = []
const injectedServices = []

const ctx = {
  remote: { settings: {}, session: {} },
  inject(names, callback) {
    injectedServices.push(names)
    callback(ctx)
  },
  slots: {
    inject(name, callback) {
      injectedSlots.push(name)
      callback()
    },
    register(definition, component) {
      registered.push({ definition, component })
      return () => {}
    },
  },
}

let payload
globalThis.window = {
  __ModuleLoader__: {
    load(options) {
      payload = options
    },
  },
}
// Node exposes a read-only navigator; the module only reads `language`.
if (typeof navigator === 'undefined') globalThis.navigator = { language: 'zh-CN' }

new Function(source)()
assert.equal(payload.id, '@local/dsh-consultant')
const plugin = payload.factory((spec) => {
  if (spec === 'react') return React
  if (spec === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`unexpected require: ${spec}`)
})
assert.deepEqual(plugin.inject, ['slots'])
plugin.apply(ctx)

assert.deepEqual(injectedServices, [['remote', 'remote.settings', 'remote.session']])
assert.deepEqual(injectedSlots, ['conversation.input.model.options'])
assert.equal(registered.length, 1)
const { definition, component } = registered[0]
assert.equal(definition.name, 'conversation.input.model.options')
assert.equal(definition.id, 'consultant')
assert.equal(typeof definition.inject, 'function')
const props = definition.inject('session-1')
assert.equal(props.sessionId, 'session-1')
assert.equal(typeof props.remote, 'object')
assert.equal(typeof component, 'function')

// Rendering with the stub React: the row is present from the first paint and
// carries the label, so a missing namespace shows as a note instead of an
// invisible row.
const tree = component({ ...props, locked: false, reportFailure: () => {} })
assert.equal(typeof tree, 'object')
assert.equal(tree.type, 'div')
console.log('client wiring: ok')
