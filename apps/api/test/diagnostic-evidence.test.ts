import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTextEvidence } from '../src/diagnostic-evidence.ts';

const id = 'ac93d022-1111-4411-8811-abcdef012345';
test('allows bounded UTF-8 diagnostic evidence without trimming retained bytes', () => {
  const input = { id, filename: 'reference_1.txt', content: 'Test\nÉchec\tاختبار\r\n' };
  assert.deepEqual(parseTextEvidence(input), input);
  assert.equal(parseTextEvidence({ ...input, content: 'é'.repeat(32768) }).content.length, 32768);
});
test('rejects path tricks, active extensions, binary/control characters, invalid UTF-8 and over-limit bytes', () => {
  for (const filename of ['../plain.txt', 'notes.txt.pdf', '/notes.txt', 'a.html', 'name\n.txt', 'x'.repeat(65) + '.txt']) {
    assert.throws(() => parseTextEvidence({ id, filename, content: 'Sample' }));
  }
  for (const content of ['', '\t \n', '\u0000', '\u007f', '\ufffd', '\ud800', 'é'.repeat(32769)]) {
    assert.throws(() => parseTextEvidence({ id, filename: 'notes.txt', content }));
  }
  assert.throws(() => parseTextEvidence({ id, filename: 'notes.txt', content: 'Sample', vehicleId: id }));
});
