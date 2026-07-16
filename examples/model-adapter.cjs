'use strict';

/**
 * model-adapter.cjs — copyable template for wiring a REAL model into Bugbot.
 *
 *   BUGBOT_MODEL=./examples/model-adapter.cjs git diff | node lib/bugbot.cjs
 *
 * Contract: export an async function call(system, prompt) that returns the
 * model's raw text reply. That's the whole integration surface. Point the
 * fetch below at any OpenAI-compatible endpoint (or swap in any SDK).
 */

const ENDPOINT = process.env.MODEL_ENDPOINT || 'http://localhost:11434/v1/chat/completions';
const MODEL = process.env.MODEL_NAME || 'your-model-name';
const API_KEY = process.env.MODEL_API_KEY || '';

module.exports = async function call(system, prompt) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: Object.assign(
      { 'content-type': 'application/json' },
      API_KEY ? { authorization: 'Bearer ' + API_KEY } : {}
    ),
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16384,
      temperature: 0,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error('model endpoint HTTP ' + res.status);
  const json = await res.json();
  return (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '';
};
