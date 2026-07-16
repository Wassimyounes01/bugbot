'use strict';

/**
 * model.cjs — resolves the model behind Bugbot.
 *
 * Set BUGBOT_MODEL to a path of a module exporting either:
 *   module.exports = async function call(system, prompt) { return 'text'; }
 * or
 *   module.exports = { call: async (system, prompt) => 'text' };
 *
 * With no adapter configured, a built-in deterministic echo model runs the
 * whole pipeline with no API key: the finder returns a clean review ([]),
 * the refuter kills anything it is shown. Safe-by-default for CI.
 */

const path = require('path');

function builtinEcho() {
  return {
    name: 'echo',
    async call(system, prompt) {
      if (/BUGBOT-REFUTER/i.test(system)) {
        return '{"verdict":"kill","reason":"echo model refutes by default — wire BUGBOT_MODEL for real review"}';
      }
      return '[]';
    },
  };
}

function resolveModel() {
  const spec = process.env.BUGBOT_MODEL;
  if (!spec) return builtinEcho();
  try {
    const mod = require(path.resolve(process.cwd(), spec));
    const fn = typeof mod === 'function' ? mod : mod && typeof mod.call === 'function' ? mod.call.bind(mod) : null;
    if (!fn) throw new Error('adapter must export async call(system, prompt) or be a function');
    return { name: mod.name || spec, call: fn };
  } catch (e) {
    console.error('bugbot: could not load BUGBOT_MODEL adapter (' + String((e && e.message) || e) + ') — using built-in echo model');
    return builtinEcho();
  }
}

module.exports = { resolveModel, builtinEcho };
