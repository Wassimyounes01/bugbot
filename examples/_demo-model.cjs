'use strict';

/**
 * _demo-model.cjs — scripted model for examples/demo.cjs. Deterministic, offline.
 * Plays the finder (returns two candidates) and the refuter (kills one, confirms one).
 */

const FINDER_REPLY = JSON.stringify([
  {
    file: 'src/user-service.js',
    line: 12,
    severity: 'critical',
    summary: 'Null dereference: the removed !user guard means user.id throws when the query returns no rows',
    failure_scenario: 'Given an id with no matching row, res.rows[0] is undefined and the return object construction throws TypeError instead of NotFoundError',
    suggested_fix: "Restore the guard: if (!user) throw new NotFoundError('user ' + id) before building the return object",
  },
  {
    file: 'src/user-service.js',
    line: 21,
    severity: 'major',
    summary: 'Possible null dereference: label.toUpperCase() when user has neither name nor email',
    failure_scenario: 'Given a user object with null name and null email, label is null and toUpperCase() throws',
    suggested_fix: "Fallback: const label = user.name || user.email || ''",
  },
]);

const CONFIRM = JSON.stringify({
  verdict: 'confirm',
  reason: 'The diff removed the only !user guard; no surrounding check prevents res.rows[0] being undefined, so user.id is a reachable TypeError.',
});

const KILL = JSON.stringify({
  verdict: 'kill',
  reason: 'The same diff adds `if (!user) return "(missing)"` at the top of formatUser, and label falls back name→email; a user with neither is not shown reachable from this change.',
});

module.exports = async function call(system, prompt) {
  if (/BUGBOT-REFUTER/i.test(system)) {
    return /removed !user guard/.test(prompt) ? CONFIRM : KILL;
  }
  return FINDER_REPLY;
};
