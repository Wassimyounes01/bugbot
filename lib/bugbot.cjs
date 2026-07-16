'use strict';

/**
 * bugbot.cjs — diff-scoped, two-stage adversarial code review.
 *
 *   1. FINDER  proposes candidate findings from a unified diff + context.
 *   2. REFUTER (adversarial) tries to kill each finding; only survivors surface.
 *
 * Fail-soft: never throws to the caller. Logs each run to data/findings.jsonl.
 * Models are injectable — see lib/model.cjs (BUGBOT_MODEL adapter, echo default).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { resolveModel } = require('./model.cjs');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.BUGBOT_DATA_DIR || path.join(ROOT, 'data');
const LOG_PATH = path.join(DATA_DIR, 'findings.jsonl');
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const DIFF_MAX_CHARS = 512 * 1024;

// ---------------------------------------------------------------------------
// Model client (lazy + fail-soft)
// ---------------------------------------------------------------------------

let _model;

function modelText(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object') {
    if (typeof raw.content === 'string') return raw.content;
    if (typeof raw.text === 'string') return raw.text;
    if (typeof raw.message === 'string') return raw.message;
    if (raw.message && typeof raw.message.content === 'string') return raw.message.content;
  }
  return String(raw);
}

async function callModel(system, prompt) {
  try {
    if (!_model) _model = resolveModel();
    const raw = await _model.call(system, prompt);
    const text = modelText(raw);
    return { ok: !!text, text };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

const NOISE_RULES = [
  'IGNORE style, formatting, whitespace, indentation, naming preferences, comments, docstrings, type annotations you merely disagree with, and import ordering.',
  'IGNORE subjective taste. IGNORE "could be cleaner". IGNORE nits.',
  'ONLY surface: logic bugs, null/undefined dereferences, race conditions, resource leaks (fd/handle/timer/stream), broken error handling (swallowed throws, missing await on promises, wrong catch), security issues (command/path/regex/template injection, path traversal, prototype pollution, secrets/credentials in code, SSRF, unsafe deserialization, ReDoS), and contract violations (caller expectations broken by this change — return shape, thrown types, side effects, ordering).',
].join('\n');

const FINDER_SYSTEM =
  'You are BUGBOT, a senior diff-scoped code reviewer. ' +
  'You review ONLY the changed hunks plus any provided context. ' +
  'You trace data flow and error paths across the change. ' +
  'You are adversarial toward bugs, ruthless toward noise. ' +
  NOISE_RULES;

const REFUTER_SYSTEM =
  'You are BUGBOT-REFUTER, an adversarial reviewer whose job is to KILL findings. ' +
  'Assume every candidate finding is a FALSE POSITIVE until proven otherwise. ' +
  'Your default verdict is "kill". Only output "confirm" when the bug is demonstrably reachable from the diff with concrete inputs. ' +
  'Re-examine against the diff and context: is the alleged input actually reachable? Is the value really nullable at that point? Is the error path actually possible? Does surrounding code already prevent it? Is it a real contract break or a disguised style complaint? ' +
  NOISE_RULES +
  '\nOnly return "confirm" if you CANNOT refute the finding with concrete code reasoning. Otherwise return "kill".';

function capDiff(diff) {
  const s = String(diff);
  if (s.length <= DIFF_MAX_CHARS) return s;
  return (
    s.slice(0, DIFF_MAX_CHARS) +
    '\n\n[DIFF TRUNCATED at ' + DIFF_MAX_CHARS +
    ' chars — review only visible hunks; do not infer beyond them.]'
  );
}

function buildFinderPrompt(diff, context, rules, maxFindings) {
  const rulesBlock =
    Array.isArray(rules) && rules.length
      ? '\n\nKNOWN FAILURE MODES in this codebase — check for these FIRST:\n' +
        rules.map((r, i) => `${i + 1}. ${String(r)}`).join('\n')
      : '';
  const ctxBlock =
    context && String(context).trim()
      ? `\n\n--- SURROUNDING FILE CONTEXT (for tracing only; do not invent findings purely outside the diff) ---\n${context}`
      : '';
  return [
    'Review the following unified diff. Trace data flow and error paths across the changed hunks.',
    NOISE_RULES,
    rulesBlock,
    ctxBlock,
    `\nReturn AT MOST ${maxFindings} findings. If the diff is genuinely clean, return [].`,
    'Each finding MUST be a JSON object with EXACTLY these keys:',
    '  file             — path as shown in the diff header',
    '  line             — integer line in the NEW file where the problem lives',
    '  severity         — "critical" | "major" | "minor"',
    '  summary          — one sentence: the bug class + the offending expression',
    '  failure_scenario — concrete: given <inputs/state>, the code does <wrong behavior>',
    '  suggested_fix    — minimal concrete change',
    '',
    'OUTPUT ONLY a JSON array of these objects. No prose. No code fences.',
    '',
    '--- DIFF ---',
    capDiff(diff),
  ].join('\n');
}

function buildRefuterPrompt(finding, diff, context) {
  const ctxBlock =
    context && String(context).trim()
      ? `\n\n--- SURROUNDING CONTEXT ---\n${context}`
      : '';
  return [
    'A prior reviewer proposed the finding below against this diff. Your job is to prove it is a FALSE POSITIVE.',
    'Assume the finding is wrong. Search the diff and context for guards, early returns, type narrowing, or unreachable paths that invalidate it.',
    'If — and only if — you cannot refute it with concrete code reasoning, confirm it.',
    ctxBlock,
    '',
    'PROPOSED FINDING (JSON):',
    JSON.stringify(finding, null, 2),
    '',
    '--- DIFF ---',
    capDiff(diff),
    '',
    'Respond with EXACTLY this JSON shape and nothing else:',
    '{"verdict":"confirm"|"kill","reason":"one or two sentences citing concrete code"}',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Defensive JSON parsing
// ---------------------------------------------------------------------------

function stripCodeFences(text) {
  let t = String(text).trim();
  if (!t) return '';
  const fenceOpen = t.match(/^```[a-zA-Z0-9]*\s*/);
  if (fenceOpen) t = t.slice(fenceOpen[0].length);
  return t.replace(/\s*```\s*$/, '').trim();
}

function balancedSliceFrom(t, start) {
  const stack = [];
  let inStr = false;
  let esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[') { stack.push(c); continue; }
    if (c === '}' || c === ']') {
      const open = stack.pop();
      if (!open) return null;
      if ((open === '{' && c !== '}') || (open === '[' && c !== ']')) return null;
      if (stack.length === 0) return t.slice(start, i + 1);
    }
  }
  return null;
}

function extractJSON(text) {
  const t = stripCodeFences(text);
  if (!t) return null;
  // Prose before the payload can contain stray braces — try up to the first
  // few plausible start points instead of trusting the earliest one.
  const starts = [];
  for (let i = 0; i < t.length && starts.length < 8; i++) {
    if (t[i] === '{' || t[i] === '[') starts.push(i);
  }
  for (const s of starts) {
    const slice = balancedSliceFrom(t, s);
    if (!slice) continue;
    try {
      return JSON.parse(slice);
    } catch {
      /* try the next start point */
    }
  }
  return null;
}

async function parseModelJSON(raw, retryAsync) {
  let parsed = extractJSON(raw);
  if (parsed !== null) return parsed;
  if (typeof retryAsync === 'function') {
    try {
      const retried = await retryAsync();
      parsed = extractJSON(retried);
      if (parsed !== null) return parsed;
    } catch {
      /* give up gracefully */
    }
  }
  return null;
}

function coerceFindingsArray(parsed) {
  if (Array.isArray(parsed)) return parsed.filter((f) => f && typeof f === 'object');
  if (parsed && Array.isArray(parsed.findings)) {
    return parsed.findings.filter((f) => f && typeof f === 'object');
  }
  if (parsed && typeof parsed === 'object' && ('summary' in parsed || 'file' in parsed)) {
    return [parsed];
  }
  return [];
}

function normalizeFinding(f) {
  const sevRaw = String((f && f.severity) || 'major').toLowerCase();
  const severity =
    sevRaw === 'critical' || sevRaw === 'major' || sevRaw === 'minor' ? sevRaw : 'major';
  let line = f && f.line;
  if (!Number.isInteger(line)) line = parseInt(line, 10);
  if (!Number.isFinite(line) || line < 1) line = 1;
  return {
    file: String((f && f.file) || '').trim(),
    line,
    severity,
    summary: String((f && f.summary) || '').trim(),
    failure_scenario: String((f && f.failure_scenario) || '').trim(),
    suggested_fix: String((f && f.suggested_fix) || '').trim(),
  };
}

function isActionableFinding(f) {
  return Boolean(f.file && f.summary && f.failure_scenario);
}

function resolveMaxFindings(opts) {
  if (typeof opts.maxFindings === 'number' && Number.isFinite(opts.maxFindings)) {
    return Math.max(0, Math.floor(opts.maxFindings));
  }
  const env = parseInt(process.env.BUGBOT_MAX_FINDINGS, 10);
  if (Number.isFinite(env) && env > 0) return env;
  return 8;
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function logRun(record) {
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.appendFileSync(LOG_PATH, JSON.stringify(record) + '\n');
  } catch {
    /* logging must never break the pipeline */
  }
}

function countDiffFiles(diff) {
  const set = new Set();
  for (const ln of String(diff || '').split(/\r?\n/)) {
    const m = /^diff --git a\/(.*) b\/(.*)$/.exec(ln);
    if (m) { set.add(m[2]); continue; }
    const p = /^\+\+\+ b\/(.*)$/.exec(ln);
    if (p) set.add(p[1]);
  }
  return Array.from(set);
}

// ---------------------------------------------------------------------------
// Refuter call site (isolated — swap the model here later)
// ---------------------------------------------------------------------------

async function runRefuter(finding, diff, context) {
  return callModel(REFUTER_SYSTEM, buildRefuterPrompt(finding, diff, context));
}

function pickVerdict(parsed) {
  if (!parsed || typeof parsed !== 'object') return 'kill';
  const v = String(parsed.verdict || '').toLowerCase();
  return v === 'confirm' || v === 'confirmed' || v === 'true' || v === 'keep' ? 'confirm' : 'kill';
}

function pickReason(parsed) {
  if (!parsed || typeof parsed !== 'object') return 'invalid refuter JSON';
  return String(parsed.reason || parsed.reasoning || 'no reason');
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

async function reviewDiff(diff, opts = {}) {
  const t0 = Date.now();
  const ms = () => Date.now() - t0;

  const context = opts.context != null ? String(opts.context) : '';
  const rules = Array.isArray(opts.rules) ? opts.rules : [];
  const source = opts.source || 'reviewDiff';
  const refute = opts.refute !== false;
  const maxFindings = resolveMaxFindings(opts);

  const empty = () => ({ findings: [], killed: [], candidates: 0, ms: ms() });

  const finish = (result, extra) => {
    logRun(Object.assign(
      {
        ts: Date.now(),
        source,
        files: countDiffFiles(diff),
        candidates: result.candidates,
        confirmed: result.findings,
        killed: result.killed,
        ms: result.ms,
      },
      extra || {}
    ));
    return result;
  };

  if (!diff || !String(diff).trim()) {
    return finish(empty(), { note: 'empty-diff' });
  }

  const finderPrompt = buildFinderPrompt(diff, context, rules, maxFindings);

  const finder = await callModel(FINDER_SYSTEM, finderPrompt);
  if (!finder.ok) {
    return finish(Object.assign(empty(), { error: finder.error }), { error: finder.error });
  }

  const parsed = await parseModelJSON(finder.text, async () => {
    const retry = await callModel(
      FINDER_SYSTEM,
      finderPrompt +
        '\n\nYour previous reply was not valid JSON. OUTPUT ONLY a valid JSON array. No prose. No code fences. No commentary.'
    );
    return retry.ok ? retry.text : '';
  });

  if (parsed === null) {
    const err = 'finder returned unparseable JSON';
    return finish(Object.assign(empty(), { error: err }), { error: err });
  }

  const candidates = coerceFindingsArray(parsed)
    .map(normalizeFinding)
    .filter(isActionableFinding)
    .slice(0, maxFindings);

  if (candidates.length === 0) return finish(empty());

  const confirmed = [];
  const killed = [];

  if (refute) {
    // Sequential on purpose — one model channel at a time keeps adapters simple.
    for (const c of candidates) {
      let verdict = 'kill';
      let reason;

      const ref = await runRefuter(c, diff, context);
      if (!ref.ok) {
        reason = 'refuter-error: ' + ref.error;
      } else {
        const vParsed = await parseModelJSON(ref.text, async () => {
          const retry = await callModel(
            REFUTER_SYSTEM,
            buildRefuterPrompt(c, diff, context) +
              '\n\nOUTPUT ONLY valid JSON: {"verdict":"confirm"|"kill","reason":"..."}'
          );
          return retry.ok ? retry.text : '';
        });
        if (vParsed === null) {
          reason = 'invalid refuter JSON';
        } else {
          verdict = pickVerdict(vParsed);
          reason = pickReason(vParsed);
        }
      }

      if (verdict === 'confirm') confirmed.push(c);
      else killed.push(Object.assign({}, c, { kill_reason: reason }));
    }
  } else {
    confirmed.push(...candidates);
  }

  return finish({
    findings: confirmed.slice(0, maxFindings),
    killed,
    candidates: candidates.length,
    ms: ms(),
  });
}

async function reviewFiles(repoRoot, files, opts = {}) {
  const fileArr = Array.isArray(files)
    ? files.map((f) => String(f).trim()).filter(Boolean)
    : String(files || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (fileArr.length === 0) {
    return { findings: [], killed: [], candidates: 0, ms: 0 };
  }

  const root = path.resolve(repoRoot || process.cwd());
  const tryDiff = (args) => {
    try {
      return (
        execFileSync('git', ['-C', root, ...args, '--', ...fileArr], {
          encoding: 'utf8',
          maxBuffer: GIT_MAX_BUFFER,
        }) || ''
      );
    } catch {
      return '';
    }
  };

  let diff = tryDiff(['diff']);
  if (!diff.trim()) diff = tryDiff(['diff', '--cached']);

  return reviewDiff(
    diff,
    Object.assign({}, opts, { source: opts.source || 'files:' + fileArr.join(',') })
  );
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function readStdinSync() {
  try {
    if (process.stdin.isTTY) return '';
    return fs.readFileSync(0, 'utf8').replace(/^﻿/, '');
  } catch {
    return '';
  }
}

function gitDiffSync(args) {
  try {
    return (
      execFileSync('git', ['-C', process.cwd(), ...args], {
        encoding: 'utf8',
        maxBuffer: GIT_MAX_BUFFER,
      }) || ''
    );
  } catch {
    return '';
  }
}

function printHuman(result) {
  if (!result) {
    console.log('bugbot: no result.');
    return;
  }
  if (result.error) console.log('bugbot: error — ' + result.error);
  const findings = result.findings || [];
  if (findings.length === 0) {
    console.log('bugbot: no confirmed findings.');
    if ((result.killed || []).length) {
      console.log('bugbot: ' + result.killed.length + ' candidate(s) killed by refuter (not surfaced).');
    }
    return;
  }
  for (const f of findings) {
    console.log('');
    console.log('[' + f.severity.toUpperCase() + '] ' + f.file + ':' + f.line);
    console.log('  summary  : ' + f.summary);
    console.log('  scenario : ' + f.failure_scenario);
    console.log('  fix      : ' + f.suggested_fix);
  }
  console.log(
    '\nbugbot: ' + findings.length + ' confirmed / ' + (result.killed || []).length +
    ' killed / ' + (result.candidates || 0) + ' candidates in ' + (result.ms || 0) + 'ms'
  );
}

async function cliMain() {
  const argv = process.argv.slice(2);
  let result;

  if (argv.includes('--staged')) {
    result = await reviewDiff(gitDiffSync(['diff', '--cached']), { source: 'cli-staged' });
  } else if (argv.includes('--files')) {
    const list = (argv[argv.indexOf('--files') + 1] || '')
      .split(',').map((s) => s.trim()).filter(Boolean);
    result = await reviewFiles(process.cwd(), list, { source: 'cli-files' });
  } else if (argv.includes('--diff')) {
    const ref = argv[argv.indexOf('--diff') + 1] || 'HEAD~1';
    result = await reviewDiff(gitDiffSync(['diff', ref]), { source: 'cli-diff:' + ref });
  } else {
    result = await reviewDiff(readStdinSync(), { source: 'cli-stdin' });
  }

  printHuman(result);

  const hasCritical = (result.findings || []).some(
    (f) => String(f.severity || '').toLowerCase() === 'critical'
  );
  process.exit(hasCritical ? 1 : 0);
}

if (require.main === module) {
  cliMain().catch((e) => {
    console.error('bugbot fatal: ' + String((e && e.message) || e));
    process.exit(2);
  });
}

module.exports = { reviewDiff, reviewFiles };
