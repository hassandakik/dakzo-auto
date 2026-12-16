import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReadiness, gates } from '../release-readiness.mjs';

const sha = 'a'.repeat(40);
const check = (overrides = {}) => ({ status: 'passed', commit: sha, reference: 'evidence/local-run-01', reviewer: 'pilot-lead', ...overrides });
const full = () => ({ candidateCommit: sha, evidence: Object.fromEntries(Object.values(gates).flat().map(key => [key, check()])) });

test('empty evidence fails all phases', () => {
  const result = evaluateReadiness({ candidateCommit: sha, evidence: {} });
  assert.equal(result.ready, false);
  assert.deepEqual(result.phases.map(x => x.ready), [false, false, false]);
});

test('skips, stale revisions and incomplete audit records fail closed', () => {
  const file = full();
  file.evidence.realWorkshop = check({ status: 'skipped' });
  file.evidence.restoreDrill = check({ commit: 'b'.repeat(40) });
  file.evidence.launchApproval = check({ reviewer: '  ' });
  const result = evaluateReadiness(file);
  assert.equal(result.ready, false);
  assert.deepEqual(result.phases.map(x => x.missing), [['realWorkshop'], ['restoreDrill'], ['launchApproval']]);
});

test('rejects malformed input and unrecognized fields in evidence', () => {
  assert.throws(() => evaluateReadiness({ candidateCommit: 'aaa', evidence: {} }));
  assert.throws(() => evaluateReadiness({ candidateCommit: sha, evidence: { pretendPass: check() } }));
});

test('complete records pass bookkeeping only and preserve staged gates', () => {
  const result = evaluateReadiness(full());
  assert.equal(result.ready, true);
  assert.deepEqual(result.phases.map(x => x.phase), [10, 11, 12]);
});
