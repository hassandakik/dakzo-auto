import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runNativeCommand } from '../mobile-command.ts';

test('native commands preserve stdout/stderr and accept a normal zero exit', async () => {
  let stdout = ''; let stderr = '';
  await runNativeCommand(process.execPath, ['-e', 'process.stdout.write("output"); process.stderr.write("warning");'], {
    timeoutMs: 5_000,
    onStdout: chunk => { stdout += chunk.toString(); },
    onStderr: chunk => { stderr += chunk.toString(); },
  });
  assert.equal(stdout, 'output');
  assert.equal(stderr, 'warning');
});

test('native commands reject a normal nonzero exit', async () => {
  await assert.rejects(runNativeCommand(process.execPath, ['-e', 'process.exit(7);'], { timeoutMs: 5_000 }), /failed \(7\)/);
});

test('native commands reject an executable that cannot start', async () => {
  await assert.rejects(runNativeCommand('dakzo-deliberately-missing-native-command', [], { timeoutMs: 5_000 }), { code: 'ENOENT' });
});

test('a timed-out CLI that exits zero on SIGTERM still fails acceptance', { skip: process.platform === 'win32', timeout: 10_000 }, async () => {
  let stdout = '';
  const source = 'process.on("SIGTERM", () => process.exit(0)); process.stdout.write("ready"); setInterval(() => {}, 100);';
  await assert.rejects(runNativeCommand(process.execPath, ['-e', source], {
    timeoutMs: 2_000, terminationGraceMs: 200,
    onStdout: chunk => { stdout += chunk.toString(); },
  }), /timed out after 2000 ms \(exit 0\)/);
  assert.equal(stdout, 'ready');
});

test('deadline escalation stops a SIGTERM-ignoring descendant after its wrapper exits zero', { skip: process.platform === 'win32', timeout: 10_000 }, async () => {
  let stdout = '';
  const descendant = 'process.on("SIGTERM", () => {}); process.stdout.write("descendant-ready"); setInterval(() => {}, 100);';
  const wrapper = `
    process.on('SIGTERM', () => process.exit(0));
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: ['ignore', 1, 2] });
    setInterval(() => {}, 100);
  `;
  await assert.rejects(runNativeCommand(process.execPath, ['-e', wrapper], {
    timeoutMs: 2_000, terminationGraceMs: 200,
    onStdout: chunk => { stdout += chunk.toString(); },
  }), /timed out after 2000 ms \(exit 0\)/);
  // The descendant retains the stdout pipe. Reaching here proves the process
  // group was stopped; killing only the zero-exit wrapper would leave it open.
  assert.equal(stdout, 'descendant-ready');
});
