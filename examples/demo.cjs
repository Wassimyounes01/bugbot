'use strict';

/**
 * demo.cjs — the full find → refute → survive pipeline on a canned buggy diff.
 *
 * A scripted model plays both seats: the FINDER proposes two candidates
 * (one real bug, one plausible-looking false positive); the REFUTER kills the
 * false positive with concrete reasoning and fails to refute the real one.
 * Deterministic, offline, $0 — run it to see exactly what Bugbot's output
 * looks like before wiring a real model.
 */

process.env.BUGBOT_MODEL = require('path').join(__dirname, '_demo-model.cjs');

const { reviewDiff } = require('../lib/bugbot.cjs');

const DIFF = `diff --git a/src/user-service.js b/src/user-service.js
index 3f1c2aa..9e4d5bb 100644
--- a/src/user-service.js
+++ b/src/user-service.js
@@ -10,12 +10,14 @@ async function getUser(id) {
   const res = await db.query('SELECT * FROM users WHERE id = ?', [id]);
-  const user = res.rows[0];
-  if (!user) throw new NotFoundError('user ' + id);
-  return user;
+  const user = res.rows[0];
+  return {
+    id: user.id,
+    name: user.name,
+    email: user.email,
+  };
 }

 function formatUser(user) {
+  if (!user) return '(missing)';
   const label = user.name || user.email;
   return label.toUpperCase();
 }
`;

(async () => {
  console.log('bugbot demo — reviewing a canned diff with a scripted model\n');
  const result = await reviewDiff(DIFF, { source: 'demo' });

  for (const f of result.findings) {
    console.log('[' + f.severity.toUpperCase() + '] ' + f.file + ':' + f.line);
    console.log('  summary  : ' + f.summary);
    console.log('  scenario : ' + f.failure_scenario);
    console.log('  fix      : ' + f.suggested_fix);
    console.log('');
  }
  for (const k of result.killed) {
    console.log('[KILLED] ' + k.file + ':' + k.line + ' — ' + k.summary);
    console.log('  refuter : ' + k.kill_reason);
    console.log('');
  }
  console.log(
    result.findings.length + ' confirmed / ' + result.killed.length +
    ' killed / ' + result.candidates + ' candidates in ' + result.ms + 'ms'
  );

  if (result.findings.length !== 1 || result.killed.length !== 1) {
    console.error('demo: unexpected result shape');
    process.exit(1);
  }
})();
