import assert from 'node:assert/strict';
import test from 'node:test';
import { supportSummary, supportTopics } from '../src/support-summary.ts';

test('support summary exports only the documented fixed fields', () => {
  for (const topic of supportTopics) assert.equal(supportSummary(topic, 'fr', 'offline'), 'DAKZO Auto support summary\nformat=1\nsurface=web\ncategory=' + topic + '\nlanguage=fr\nbrowser_network_hint=offline\n');
});
test('unexpected data cannot become a line or include a secret in the export', () => {
  const secret = 'person@fixture.invalid\ntoken=private-value';
  const result = supportSummary(secret, { email: secret }, secret);
  assert.equal(result, supportSummary('other', 'en', 'unknown'));
  assert.ok(!result.includes(secret));
});
